"use client";

import { Code, EmptyState, SectionHeader, Tag } from "@devhub/ui/components/dh-atoms";
import { LogsViewer } from "@/components/logs-viewer";
import { DhButton, DhIconButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { DhModal } from "@devhub/ui/components/dh-modal";
import { DhTabs } from "@devhub/ui/components/dh-tabs";
import { Icon } from "@devhub/ui/components/icon";
import { PhasePill } from "@devhub/ui/components/phase-pill";
import { CopyButton } from "@devhub/ui/components/copy-button";
import { relTime } from "@devhub/ui/lib/time";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { href } from "@/lib/href";
import { trpc } from "@/utils/trpc";

type Tab = "overview" | "connect" | "events" | "logs" | "spec";

export default function InstanceDetailClient({ name }: { name: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const inst = useQuery({
    ...trpc.appInstance.get.queryOptions({ name }),
    refetchInterval: (q) => {
      const data = q.state.data as { phase: string; url?: string } | undefined;
      // Poll faster while provisioning AND while we expect a URL but don't
      // have one yet — the URL is written by reconcileHTTPRoute on a later
      // pass than the initial pod create, so the first detail page load
      // commonly catches the instance mid-provision.
      if (data?.phase === "Provisioning") return 5000;
      if (data && !data.url) return 10000;
      return 30000;
    },
  });
  const templates = useQuery(trpc.appTemplate.list.queryOptions());
  const exposesWebUi = !!templates.data?.find((t) => t.name === inst.data?.templateRef)?.exposesWebUi;
  const [tab, setTab] = useState<Tab>("overview");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const restartMutation = useMutation(
    trpc.appInstance.restart.mutationOptions({
      onSuccess: () => {
        toast.success(`Restart requested for ${name}`);
        queryClient.invalidateQueries({ queryKey: trpc.appInstance.get.queryKey({ name }) });
      },
      onError: (err) => toast.error(err.message),
    }),
  );
  const deleteMutation = useMutation(
    trpc.appInstance.delete.mutationOptions({
      onSuccess: () => {
        toast.success(`Deleted ${name}`);
        router.push("/app-instances");
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  if (inst.isLoading) {
    return (
      <DhCard padding={32}>
        <EmptyState icon="server" title="Loading…" />
      </DhCard>
    );
  }
  if (inst.error || !inst.data) {
    return (
      <DhCard padding={32}>
        <EmptyState
          icon="server"
          title="Instance not found"
          body="It might have been deleted or you don't have access."
          action={
            <Link href="/app-instances" style={{ textDecoration: "none" }}>
              <DhButton>Back to instances</DhButton>
            </Link>
          }
        />
      </DhCard>
    );
  }

  const i = inst.data;
  const tabs = [
    { value: "overview", label: "Overview" },
    { value: "connect", label: "Connect", icon: "key" },
    { value: "events", label: "Events" },
    { value: "logs", label: "Logs", icon: "terminal" },
    { value: "spec", label: "Spec" },
  ] as const;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <DhCard padding={0} style={{ overflow: "hidden" }}>
        <div style={{ padding: "22px 24px", display: "flex", alignItems: "flex-start", gap: 16 }}>
          <div
            style={{
              width: 56,
              height: 56,
              borderRadius: 13,
              flexShrink: 0,
              background: "var(--accent-soft)",
              color: "var(--accent)",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Icon name="server" size={26} />
          </div>
          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 7 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <h1 style={{ margin: 0, fontSize: 22, fontWeight: 600, letterSpacing: "-0.02em" }}>{i.name}</h1>
              <PhasePill phase={i.phase} showDot />
              {i.ready && <Tag color="accent" icon="checkCircle">ready</Tag>}
            </div>
            <div style={{ fontSize: 12.5, color: "var(--fg-muted)", display: "flex", gap: 10, flexWrap: "wrap" }}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                <Icon name="template" size={12} />
                <Link
                  href={href.template(i.templateRef)}
                  style={{ color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}
                >
                  {i.templateRef}
                </Link>
              </span>
              <span>·</span>
              <span style={{ fontFamily: "var(--font-mono)" }}>{i.namespace}</span>
              <span>·</span>
              <span>Created {relTime(i.createdAt)}</span>
              {i.storage && (
                <>
                  <span>·</span>
                  <span>{i.storage} storage</span>
                </>
              )}
            </div>
          </div>
          <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
            {i.url ? (
              <a
                href={i.url}
                target="_blank"
                rel="noreferrer"
                style={{ textDecoration: "none" }}
                title={`Auto-exposed Web UI: ${i.url}`}
              >
                <DhButton variant="primary" icon="external">Web UI</DhButton>
              </a>
            ) : exposesWebUi ? (
              <DhButton
                variant="primary"
                icon="globe"
                disabled
                title="The operator hasn't finished reconciling the HTTPRoute yet. Check the AppInstance's RouteReady condition with kubectl describe if this persists."
              >
                Web UI · pending
              </DhButton>
            ) : null}
            <DhButton icon="restart" onClick={() => restartMutation.mutate({ name })}>
              Restart
            </DhButton>
            <DhIconButton name="trash" title="Delete" onClick={() => setConfirmDelete(true)} />
          </div>
        </div>
        <DhTabs value={tab} onChange={(t) => setTab(t as Tab)} tabs={[...tabs]} style={{ padding: "0 24px" }} />
      </DhCard>

      {tab === "overview" && <OverviewTab inst={i} />}
      {tab === "connect" && <ConnectTab name={i.name} hasCredentials={!!i.credentialsSecret} connectionURL={pickConn(i)} externalUrl={i.url} />}
      {tab === "events" && <EventsTab name={i.name} />}
      {tab === "logs" && <LogsTab name={i.name} />}
      {tab === "spec" && <SpecTab inst={i} />}

      <DhModal
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Delete instance?"
        width={420}
        footer={
          <>
            <DhButton onClick={() => setConfirmDelete(false)}>Cancel</DhButton>
            <DhButton variant="danger" icon="trash" disabled={deleteMutation.isPending} onClick={() => deleteMutation.mutate({ name })}>
              {deleteMutation.isPending ? "Deleting…" : "Delete"}
            </DhButton>
          </>
        }
      >
        <p style={{ margin: 0, fontSize: 13, color: "var(--fg-muted)", lineHeight: 1.5 }}>
          Permanently delete <strong style={{ color: "var(--fg)", fontFamily: "var(--font-mono)" }}>{name}</strong>{" "}
          and its associated Deployment, Service, PVC, and credentials. This can&rsquo;t be undone.
        </p>
      </DhModal>
    </div>
  );
}

interface InstanceDetail {
  name: string;
  templateRef: string;
  phase: string;
  ready: boolean;
  namespace: string;
  storage: string;
  url: string;
  credentialsSecret: string;
  createdAt: string;
  conditions: { type: string; status: string; reason?: string; message?: string }[];
}

function pickConn(_inst: InstanceDetail): string {
  // The detail endpoint doesn't compute connectionURL; we surface the credential
  // values via the Connect tab. Internal DNS for the namespace is derived where
  // possible.
  return "";
}

/* ─── Tabs ─── */

function OverviewTab({ inst }: { inst: InstanceDetail }) {
  return (
    <div className="dh-2col">
      <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        <DhCard padding={0}>
          <div style={{ padding: 16, borderBottom: "1px solid var(--border)" }}>
            <SectionHeader
              title="Conditions"
              eyebrow="Operator status"
              dense
              action={
                <span
                  style={{
                    fontSize: 11,
                    color: "var(--fg-subtle)",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                  }}
                >
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 999,
                      background: "var(--status-ready)",
                      animation: "dh-pulse-soft 2s ease-in-out infinite",
                    }}
                  />
                  refreshing every 5s
                </span>
              }
            />
          </div>
          <div>
            {inst.conditions.length === 0 ? (
              <div style={{ padding: 28, textAlign: "center", color: "var(--fg-subtle)", fontSize: 13 }}>
                No conditions yet.
              </div>
            ) : (
              inst.conditions.map((c, i) => {
                const isFail = c.status === "False" && c.type === "Available";
                const color = isFail
                  ? "var(--status-failed)"
                  : c.status === "True"
                    ? "var(--status-ready)"
                    : "var(--fg-muted)";
                return (
                  <div
                    key={i}
                    style={{
                      display: "flex",
                      alignItems: "flex-start",
                      gap: 12,
                      padding: "14px 16px",
                      borderTop: i === 0 ? "none" : "1px solid var(--border)",
                      background: isFail ? "color-mix(in oklch, var(--status-failed) 5%, transparent)" : "transparent",
                    }}
                  >
                    <Icon
                      name={c.status === "True" ? "checkCircle" : "xCircle"}
                      size={16}
                      color={color}
                      style={{ marginTop: 2, flexShrink: 0 }}
                    />
                    <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 3 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <span style={{ fontSize: 13, fontWeight: 600 }}>{c.type}</span>
                        <Tag size="sm" style={{ color, background: isFail ? "var(--status-failed-bg)" : c.status === "True" ? "var(--status-ready-bg)" : "var(--bg-sunken)", border: "none" }}>
                          {c.status}
                        </Tag>
                        {c.reason && <Code>{c.reason}</Code>}
                      </div>
                      {c.message && (
                        <div style={{ fontSize: 12.5, color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}>
                          {c.message}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </DhCard>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        <DhCard padding={16}>
          <SectionHeader title="Resources" eyebrow="Allocation" dense />
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <MetaRow label="Namespace" mono>
              {inst.namespace}
            </MetaRow>
            <MetaRow label="Template" mono>
              {inst.templateRef}
            </MetaRow>
            <MetaRow label="Storage">{inst.storage || "—"}</MetaRow>
            <MetaRow label="Age">{relTime(inst.createdAt)}</MetaRow>
          </div>
        </DhCard>
        <MetricsCard name={inst.name} kind="appInstance" />
      </div>
    </div>
  );
}

function MetricsCard({ name, kind }: { name: string; kind: "appInstance" | "workspace" }) {
  const procedure = kind === "appInstance" ? trpc.appInstance.metrics : trpc.workspace.metrics;
  const metrics = useQuery({
    ...procedure.queryOptions({ name }),
    refetchInterval: 15000,
  });

  if (metrics.isLoading) {
    return (
      <DhCard padding={16}>
        <SectionHeader title="Pod metrics" eyebrow="metrics-server" dense />
        <span style={{ fontSize: 12.5, color: "var(--fg-subtle)" }}>Loading…</span>
      </DhCard>
    );
  }
  if (!metrics.data) {
    return (
      <DhCard padding={16}>
        <SectionHeader title="Pod metrics" eyebrow="metrics-server" dense />
        <span style={{ fontSize: 12.5, color: "var(--fg-subtle)" }}>
          Metrics unavailable. Install metrics-server, or wait for the pod to start.
        </span>
      </DhCard>
    );
  }
  const m = metrics.data;
  return (
    <DhCard padding={16}>
      <SectionHeader title="Pod metrics" eyebrow={`${m.podCount} pod${m.podCount === 1 ? "" : "s"}`} dense />
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <MetaRow label="CPU" mono>{m.cpu}</MetaRow>
        <MetaRow label="Memory" mono>{m.memory}</MetaRow>
      </div>
    </DhCard>
  );
}

function ConnectTab({ name, hasCredentials, connectionURL, externalUrl }: { name: string; hasCredentials: boolean; connectionURL: string; externalUrl: string }) {
  const creds = useQuery({
    ...trpc.appInstance.getCredentials.queryOptions({ name }),
    enabled: hasCredentials,
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      {(externalUrl || connectionURL) && (
        <DhCard padding={16}>
          <SectionHeader title="URLs" dense />
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {externalUrl && <ConnectionRow label="Web UI" value={externalUrl} external />}
            {connectionURL && <ConnectionRow label="Internal URL" value={connectionURL} />}
          </div>
        </DhCard>
      )}

      {hasCredentials ? (
        creds.isLoading ? (
          <DhCard padding={32}>
            <EmptyState icon="key" title="Loading credentials…" />
          </DhCard>
        ) : creds.error ? (
          <DhCard padding={32}>
            <EmptyState icon="key" title="Could not load credentials" body={creds.error.message} />
          </DhCard>
        ) : creds.data ? (
          <DhCard padding={16}>
            <SectionHeader title="Credentials" eyebrow="Secret values" dense />
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {Object.entries(creds.data).map(([k, v]) => (
                <CredentialRow key={k} keyName={k} value={v} />
              ))}
            </div>
          </DhCard>
        ) : null
      ) : (
        <DhCard padding={32}>
          <EmptyState icon="key" title="No credentials" body="This template doesn't ship credentials. Connect with the internal URL directly." />
        </DhCard>
      )}
    </div>
  );
}

function CredentialRow({ keyName, value }: { keyName: string; value: string }) {
  const isSecret = /pass(word)?|secret|token|key$/i.test(keyName);
  const [reveal, setReveal] = useState(!isSecret);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span style={{ fontSize: 11, color: "var(--fg-subtle)", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.06em", fontFamily: "var(--font-mono)" }}>
          {keyName}
        </span>
        {isSecret && (
          <DhButton size="sm" variant="ghost" icon={reveal ? "eyeOff" : "eye"} onClick={() => setReveal((r) => !r)}>
            {reveal ? "Hide" : "Reveal"}
          </DhButton>
        )}
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <code
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: 11.5,
            fontFamily: "var(--font-mono)",
            color: "var(--fg)",
            padding: "7px 10px",
            background: "var(--bg-sunken)",
            border: "1px solid var(--border)",
            borderRadius: 6,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {reveal ? value : "•".repeat(Math.min(28, value.length))}
        </code>
        <CopyButton text={value} size={14} />
      </div>
    </div>
  );
}

function ConnectionRow({ label, value, external }: { label: string; value: string; external?: boolean }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
      <span style={{ fontSize: 11, color: "var(--fg-subtle)", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.06em" }}>
        {label}
      </span>
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <code
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: 11.5,
            fontFamily: "var(--font-mono)",
            color: "var(--fg)",
            padding: "7px 10px",
            background: "var(--bg-sunken)",
            border: "1px solid var(--border)",
            borderRadius: 6,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {value}
        </code>
        <CopyButton text={value} size={14} />
        {external && (
          <a href={value} target="_blank" rel="noreferrer" style={{ textDecoration: "none" }}>
            <DhIconButton name="external" title="Open" />
          </a>
        )}
      </div>
    </div>
  );
}

function MetaRow({ label, children, mono }: { label: string; children: React.ReactNode; mono?: boolean }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12.5 }}>
      <span style={{ color: "var(--fg-subtle)" }}>{label}</span>
      <span style={{ color: "var(--fg)", fontFamily: mono ? "var(--font-mono)" : undefined }}>{children}</span>
    </div>
  );
}

function EventsTab({ name }: { name: string }) {
  const events = useQuery({
    ...trpc.appInstance.events.queryOptions({ name }),
    refetchInterval: 8000,
  });
  return <EventsList isLoading={events.isLoading} events={events.data ?? []} />;
}

interface EventRow {
  type: string;
  reason: string;
  message: string;
  count: number;
  firstAt: string;
  lastAt: string;
  involvedKind: string;
  involvedName: string;
}

function EventsList({ isLoading, events }: { isLoading: boolean; events: EventRow[] }) {
  if (isLoading) {
    return (
      <DhCard padding={32}>
        <EmptyState icon="activity" title="Loading events…" />
      </DhCard>
    );
  }
  if (events.length === 0) {
    return (
      <DhCard padding={32}>
        <EmptyState icon="activity" title="No recent events" body="No Kubernetes events in the last cluster window." />
      </DhCard>
    );
  }
  return (
    <DhCard padding={0}>
      <div style={{ padding: "12px 16px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span style={{ fontSize: 12.5, fontWeight: 600 }}>{events.length} recent events</span>
        <span style={{ fontSize: 11, color: "var(--fg-subtle)" }}>refreshing every 8s</span>
      </div>
      <div>
        {events.map((e, i) => {
          const isWarn = e.type === "Warning";
          const color = isWarn ? "var(--status-failed)" : "var(--fg-muted)";
          const bg = isWarn ? "var(--status-failed-bg)" : "var(--bg-sunken)";
          return (
            <div
              key={i}
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 12,
                padding: "12px 16px",
                borderTop: i === 0 ? "none" : "1px solid var(--border)",
                background: isWarn ? "color-mix(in oklch, var(--status-failed) 5%, transparent)" : "transparent",
              }}
            >
              <Tag size="sm" style={{ background: bg, color, border: "none", flexShrink: 0 }}>
                {e.type}
              </Tag>
              <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>{e.reason}</span>
                  <span style={{ fontSize: 11, color: "var(--fg-subtle)", fontFamily: "var(--font-mono)" }}>
                    {e.involvedKind}/{e.involvedName}
                  </span>
                  {e.count > 1 && (
                    <span style={{ fontSize: 11, color: "var(--fg-subtle)" }}>×{e.count}</span>
                  )}
                </div>
                <div style={{ fontSize: 12.5, color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}>{e.message}</div>
              </div>
              <span style={{ fontSize: 11, color: "var(--fg-subtle)", flexShrink: 0 }}>{relTime(e.lastAt)}</span>
            </div>
          );
        })}
      </div>
    </DhCard>
  );
}

function LogsTab({ name }: { name: string }) {
  return <LogsViewer kind="appInstance" name={name} />;
}

function SpecTab({ inst }: { inst: InstanceDetail }) {
  return (
    <DhCard padding={16}>
      <SectionHeader title="Spec" eyebrow="As stored on the CR" dense />
      <Code multiline>
        {JSON.stringify(
          {
            spec: {
              templateRef: inst.templateRef,
              storage: inst.storage || undefined,
            },
            status: {
              phase: inst.phase,
              ready: inst.ready,
              url: inst.url || undefined,
              credentialsSecret: inst.credentialsSecret || undefined,
              conditions: inst.conditions,
            },
          },
          null,
          2,
        )}
      </Code>
    </DhCard>
  );
}
