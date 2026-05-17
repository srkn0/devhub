"use client";

import { CopyButton } from "@devhub/ui/components/copy-button";
import { DhListSkeleton, EmptyState, Tag } from "@devhub/ui/components/dh-atoms";
import { DhButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { DhInput } from "@devhub/ui/components/dh-input";
import { DhModal } from "@devhub/ui/components/dh-modal";
import { FilterChips } from "@devhub/ui/components/filter-chips";
import { Icon } from "@devhub/ui/components/icon";
import { PageHeader } from "@devhub/ui/components/page-header";
import { PhasePill } from "@devhub/ui/components/phase-pill";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";
import { NoActiveEnv } from "@/components/no-active-env";
import { href } from "@/lib/href";
import { trpc } from "@/utils/trpc";

type PhaseFilter = "All" | "Ready" | "Provisioning" | "Failed";
const PHASE_OPTIONS: readonly PhaseFilter[] = ["All", "Ready", "Provisioning", "Failed"] as const;

// preset → (icon, hue) for the colored avatar on each card.
const PRESET_VIS: Record<string, { icon: string; hue: number }> = {
  postgres: { icon: "database", hue: 250 },
  mysql: { icon: "database", hue: 70 },
  mongodb: { icon: "database", hue: 145 },
  redis: { icon: "zap", hue: 25 },
  nats: { icon: "activity", hue: 200 },
  rabbitmq: { icon: "shuffle", hue: 30 },
  elasticsearch: { icon: "layers", hue: 80 },
  minio: { icon: "cube", hue: 30 },
};

export default function AppInstancesClient() {
  const queryClient = useQueryClient();
  const { data: session, isPending: sessionPending } = authClient.useSession();
  const activeOrgId = session?.session?.activeOrganizationId;

  const instances = useQuery({
    ...trpc.appInstance.list.queryOptions(),
    enabled: !!activeOrgId,
    refetchInterval: (q) => {
      const data = q.state.data as { phase: string }[] | undefined;
      return data?.some((i) => i.phase === "Provisioning") ? 5000 : 30000;
    },
  });
  const templates = useQuery(trpc.appTemplate.list.queryOptions());

  const deleteMutation = useMutation(
    trpc.appInstance.delete.mutationOptions({
      onSuccess: (_, vars) => {
        queryClient.invalidateQueries({ queryKey: trpc.appInstance.list.queryKey() });
        toast.success(`Deleted ${vars.name}`);
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const [q, setQ] = useState("");
  const [phaseFilter, setPhaseFilter] = useState<PhaseFilter>("All");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const presetByTemplateRef = useMemo(() => {
    const map: Record<string, string | undefined> = {};
    templates.data?.forEach((t) => {
      if (t.sourceType === "builtin" && t.preset) map[t.name] = t.preset;
    });
    return map;
  }, [templates.data]);
  const exposesWebUiByTemplateRef = useMemo(() => {
    const map: Record<string, boolean> = {};
    templates.data?.forEach((t) => {
      map[t.name] = !!t.exposesWebUi;
    });
    return map;
  }, [templates.data]);

  const filtered = useMemo(() => {
    const data = instances.data ?? [];
    return data.filter((i) => {
      if (q && !i.name.toLowerCase().includes(q.toLowerCase()) && !i.templateRef.toLowerCase().includes(q.toLowerCase())) {
        return false;
      }
      if (phaseFilter !== "All" && i.phase !== phaseFilter) return false;
      return true;
    });
  }, [instances.data, q, phaseFilter]);

  const counts = useMemo(() => {
    const data = instances.data ?? [];
    return {
      All: data.length,
      Ready: data.filter((i) => i.phase === "Ready").length,
      Provisioning: data.filter((i) => i.phase === "Provisioning").length,
      Failed: data.filter((i) => i.phase === "Failed").length,
    } as Record<PhaseFilter, number>;
  }, [instances.data]);

  // Wait for the first session resolution before deciding "no env" —
  // otherwise a hard reload flashes the empty state for a frame.
  if (sessionPending) {
    return <DhListSkeleton count={6} />;
  }
  if (!activeOrgId) {
    return (
      <NoActiveEnv
        icon="server"
        body="App instances live inside an environment. Switch to one in the sidebar, or create your own."
      />
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <PageHeader
        title="App instances"
        subtitle="Backing services running in your environment."
        actions={
          <>
            <Tag icon="server">{instances.data?.length ?? 0} total</Tag>
            <Link href="/app-instances/new" style={{ textDecoration: "none" }}>
              <DhButton variant="primary" icon="plus">
                Deploy app
              </DhButton>
            </Link>
          </>
        }
      />

      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
        <DhInput
          value={q}
          onChange={setQ}
          placeholder="Search by name or template…"
          prefix={<Icon name="search" size={14} />}
          containerStyle={{ flex: 1, maxWidth: 360 }}
        />
        <FilterChips options={PHASE_OPTIONS} value={phaseFilter} onChange={setPhaseFilter} counts={counts} />
      </div>

      {instances.isLoading ? (
        <DhListSkeleton count={6} />
      ) : filtered.length === 0 ? (
        <DhCard padding={36}>
          <EmptyState
            icon="server"
            title="No app instances yet"
            body="Deploy your first backing service from the catalog."
            action={
              <Link href="/app-instances/new" style={{ textDecoration: "none" }}>
                <DhButton variant="primary" icon="plus">
                  Deploy app
                </DhButton>
              </Link>
            }
          />
        </DhCard>
      ) : (
        <div className="dh-card-grid">
          {filtered.map((inst) => (
            <InstanceTile
              key={inst.name}
              inst={inst}
              preset={presetByTemplateRef[inst.templateRef]}
              exposesWebUi={!!exposesWebUiByTemplateRef[inst.templateRef]}
              onDeleteClick={() => setConfirmDelete(inst.name)}
            />
          ))}
        </div>
      )}

      <DhModal
        open={!!confirmDelete}
        onClose={() => setConfirmDelete(null)}
        title="Delete instance?"
        width={420}
        footer={
          <>
            <DhButton onClick={() => setConfirmDelete(null)}>Cancel</DhButton>
            <DhButton
              variant="danger"
              icon="trash"
              onClick={() => {
                if (confirmDelete) deleteMutation.mutate({ name: confirmDelete });
                setConfirmDelete(null);
              }}
            >
              Delete
            </DhButton>
          </>
        }
      >
        <p style={{ margin: 0, fontSize: 13, color: "var(--fg-muted)", lineHeight: 1.5 }}>
          Permanently delete <strong style={{ color: "var(--fg)", fontFamily: "var(--font-mono)" }}>{confirmDelete}</strong>{" "}
          and its associated Deployment, Service, PVC, and credentials secret. This can&rsquo;t be undone.
        </p>
      </DhModal>
    </div>
  );
}

interface Instance {
  name: string;
  templateRef: string;
  phase: string;
  url: string;
  connectionURL: string;
  credentialsSecret: string;
}

function InstanceTile({
  inst,
  preset,
  exposesWebUi,
  onDeleteClick,
}: {
  inst: Instance;
  preset?: string;
  exposesWebUi?: boolean;
  onDeleteClick: () => void;
}) {
  const router = useRouter();
  const vis = (preset && PRESET_VIS[preset]) || { icon: "server", hue: 270 };

  return (
    <DhCard
      padding={14}
      interactive
      onClick={() => router.push(href.appInstance(inst.name))}
      style={{ display: "flex", flexDirection: "column", gap: 10 }}
    >
      <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
        <div
          style={{
            width: 32,
            height: 32,
            borderRadius: 8,
            flexShrink: 0,
            background: `oklch(0.62 0.13 ${vis.hue} / 0.13)`,
            color: `oklch(0.5 0.18 ${vis.hue})`,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon name={vis.icon} size={16} />
        </div>
        <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
          <span style={{ fontSize: 13.5, fontWeight: 600, letterSpacing: "-0.01em" }}>{inst.name}</span>
          <span style={{ fontSize: 11.5, color: "var(--fg-subtle)", fontFamily: "var(--font-mono)" }}>
            {inst.templateRef}
          </span>
        </div>
        <PhasePill phase={inst.phase} size="sm" showDot />
      </div>

      {inst.url ? (
        <UrlRow label="Web UI" url={inst.url} icon="globe" external />
      ) : exposesWebUi ? (
        <PendingUrlRow label="Web UI" />
      ) : null}

      {inst.connectionURL && (
        <UrlRow label="Connect" url={inst.connectionURL} />
      )}

      <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }} onClick={(e) => e.stopPropagation()}>
        {inst.url && (
          <a
            href={inst.url}
            target="_blank"
            rel="noreferrer"
            style={{ display: "inline-flex", textDecoration: "none" }}
            title={`Open the auto-exposed Web UI at ${inst.url}`}
          >
            <DhButton size="sm" icon="external">
              Open
            </DhButton>
          </a>
        )}
        <DhButton size="sm" variant="ghost" icon="trash" onClick={onDeleteClick} title="Delete">
          {" "}
        </DhButton>
      </div>
    </DhCard>
  );
}

function UrlRow({ label, url, icon, external }: { label: string; url: string; icon?: string; external?: boolean }) {
  const body = (
    <code
      style={{
        flex: 1,
        minWidth: 0,
        fontSize: 11,
        fontFamily: "var(--font-mono)",
        color: external ? "var(--accent)" : "var(--fg-muted)",
        padding: "5px 8px",
        background: "var(--bg-sunken)",
        border: "1px solid var(--border)",
        borderRadius: 5,
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
      }}
      title={url}
    >
      {url}
    </code>
  );
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6 }} onClick={(e) => e.stopPropagation()}>
      {icon && <Icon name={icon} size={12} color="var(--fg-subtle)" />}
      <span style={{ fontSize: 10, color: "var(--fg-subtle)", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.06em" }}>
        {label}
      </span>
      {external ? (
        <a href={url} target="_blank" rel="noreferrer" style={{ flex: 1, minWidth: 0, textDecoration: "none" }}>
          {body}
        </a>
      ) : (
        body
      )}
      <CopyButton text={url} size={13} />
    </div>
  );
}

function PendingUrlRow({ label }: { label: string }) {
  return (
    <div
      style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: "var(--fg-subtle)" }}
      title="The operator is reconciling the HTTPRoute. Check the AppInstance's RouteReady condition with kubectl describe if this persists."
    >
      <Icon name="globe" size={12} />
      <span style={{ fontSize: 10, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.06em" }}>{label}</span>
      <span style={{ fontStyle: "italic" }}>provisioning…</span>
    </div>
  );
}
