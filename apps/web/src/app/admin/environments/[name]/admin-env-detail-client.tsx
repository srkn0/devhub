"use client";

import { SectionHeader } from "@devhub/ui/components/dh-atoms";
import { DhButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { DhInput } from "@devhub/ui/components/dh-input";
import { PageHeader } from "@devhub/ui/components/page-header";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Route } from "next";
import Link from "next/link";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { safeHost } from "@/lib/href";
import { trpc } from "@/utils/trpc";

export default function AdminEnvDetailClient({ envName }: { envName: string }) {
  const queryClient = useQueryClient();
  const detail = useQuery(trpc.admin.environments.getByName.queryOptions({ envName }));

  if (detail.isLoading) {
    return <div style={{ padding: 16, fontSize: 13, color: "var(--fg-subtle)" }}>Loading…</div>;
  }
  if (detail.error) {
    return (
      <div style={{ padding: 16, fontSize: 13, color: "var(--status-failed)" }}>
        {detail.error.message}
      </div>
    );
  }
  if (!detail.data) return null;

  const env = detail.data;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18, maxWidth: 1080, margin: "0 auto" }}>
      <PageHeader
        title={env.envName}
        subtitle={
          <span>
            <Link href="/admin/environments" style={{ color: "var(--accent)" }}>
              ← All environments
            </Link>
            <span style={{ marginLeft: 12, color: "var(--fg-subtle)" }}>
              org: {env.orgName} · ns: {env.namespace ?? "—"} · phase: {env.phase ?? "—"}
            </span>
          </span>
        }
      />

      <DhCard padding={18}>
        <SectionHeader title="Profile" dense />
        <div style={{ display: "grid", gridTemplateColumns: "160px 1fr", rowGap: 8, columnGap: 16, fontSize: 13 }}>
          <Cell label="Environment name" mono>
            {env.envName}
          </Cell>
          <Cell label="K8s namespace" mono>
            {env.namespace ?? <Muted>(none)</Muted>}
          </Cell>
          <Cell label="K8s phase">{env.phase ?? <Muted>(unknown)</Muted>}</Cell>
          <Cell label="Organization">{env.orgName}</Cell>
          <Cell label="Org slug" mono>
            {env.orgSlug ?? <Muted>—</Muted>}
          </Cell>
          <Cell label="Created">{new Date(env.createdAt).toISOString().slice(0, 19).replace("T", " ")}</Cell>
        </div>
      </DhCard>

      <QuotaForm
        envName={env.envName}
        initial={{
          maxAppInstances: env.maxAppInstances,
          maxWorkspaces: env.maxWorkspaces,
          cpu: env.resources?.cpu ?? "",
          memory: env.resources?.memory ?? "",
          defaultCpu: env.resources?.defaultCpu ?? "",
          defaultMemory: env.resources?.defaultMemory ?? "",
        }}
        defaults={env.resourceDefaults}
        onSaved={() => {
          queryClient.invalidateQueries({
            queryKey: trpc.admin.environments.getByName.queryKey({ envName: env.envName }),
          });
        }}
      />

      <div className="dh-2col" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 18 }}>
        <DhCard padding={18}>
          <SectionHeader
            title="Members"
            eyebrow={`${env.members.length} total`}
            dense
          />
          {env.members.length === 0 ? (
            <Muted>No members.</Muted>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {env.members.map((m) => (
                <div
                  key={m.memberId}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    padding: "8px 10px",
                    background: "var(--bg-sunken)",
                    borderRadius: 6,
                    fontSize: 13,
                  }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <Link
                      href={`/admin/users/${m.userId}`}
                      style={{ fontWeight: 500, color: "var(--fg)", textDecoration: "none" }}
                    >
                      {m.name || m.email}
                    </Link>
                    <div style={{ fontSize: 11.5, color: "var(--fg-subtle)" }}>{m.email}</div>
                  </div>
                  <Badge variant={m.role === "owner" ? "accent" : "default"}>{m.role}</Badge>
                  {m.platformRole === "admin" && <Badge variant="accent">admin</Badge>}
                  {m.banned && <Badge variant="danger">banned</Badge>}
                </div>
              ))}
            </div>
          )}
        </DhCard>

        <DhCard padding={18}>
          <SectionHeader title="Recent audit (last 30)" dense />
          {env.recentAudit.length === 0 ? (
            <Muted>No audit events.</Muted>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {env.recentAudit.map((a) => (
                <div
                  key={a.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    padding: "6px 10px",
                    fontSize: 12,
                    background: "var(--bg-sunken)",
                    borderRadius: 6,
                  }}
                >
                  <span style={{ fontFamily: "var(--font-mono)", color: "var(--fg-muted)" }}>
                    {new Date(a.createdAt).toISOString().slice(11, 19)}
                  </span>
                  <span style={{ fontWeight: 600 }}>{a.action}</span>
                  <span style={{ color: "var(--fg-subtle)", fontFamily: "var(--font-mono)", fontSize: 11.5 }}>
                    {a.resourceId}
                  </span>
                </div>
              ))}
            </div>
          )}
        </DhCard>
      </div>

      <DhCard padding={18}>
        <SectionHeader
          title="App instances"
          eyebrow={`${env.appInstances.length} of ${env.maxAppInstances || "unlimited"}`}
          dense
        />
        {env.appInstances.length === 0 ? (
          <Muted>No app instances.</Muted>
        ) : (
          <ResourceList
            items={env.appInstances.map((i) => ({
              name: i.name,
              phase: i.phase,
              ready: i.ready,
              url: i.url,
              detail: i.templateRef ? `template: ${i.templateRef}` : "",
              href: `/admin/instances/${env.envName}/${i.name}` as Route,
            }))}
          />
        )}
      </DhCard>

      <DhCard padding={18}>
        <SectionHeader
          title="Workspaces"
          eyebrow={`${env.workspaces.length} of ${env.maxWorkspaces || "unlimited"}`}
          dense
        />
        {env.workspaces.length === 0 ? (
          <Muted>No workspaces.</Muted>
        ) : (
          <ResourceList
            items={env.workspaces.map((w) => ({
              name: w.name,
              phase: w.phase,
              ready: w.ready,
              url: w.url,
              detail: "",
              href: `/admin/workspaces/${env.envName}/${w.name}` as Route,
            }))}
          />
        )}
      </DhCard>
    </div>
  );
}

function QuotaForm({
  envName,
  initial,
  defaults,
  onSaved,
}: {
  envName: string;
  initial: {
    maxAppInstances: number;
    maxWorkspaces: number;
    cpu: string;
    memory: string;
    defaultCpu: string;
    defaultMemory: string;
  };
  defaults: { cpu: string; memory: string; defaultCpu: string; defaultMemory: string };
  onSaved: () => void;
}) {
  const [maxAppInstances, setMaxAppInstances] = useState(String(initial.maxAppInstances));
  const [maxWorkspaces, setMaxWorkspaces] = useState(String(initial.maxWorkspaces));
  const [cpu, setCpu] = useState(initial.cpu);
  const [memory, setMemory] = useState(initial.memory);
  const [defaultCpu, setDefaultCpu] = useState(initial.defaultCpu);
  const [defaultMemory, setDefaultMemory] = useState(initial.defaultMemory);

  // Refresh inputs when the underlying CR changes (e.g. another tab saved).
  useEffect(() => {
    setMaxAppInstances(String(initial.maxAppInstances));
    setMaxWorkspaces(String(initial.maxWorkspaces));
    setCpu(initial.cpu);
    setMemory(initial.memory);
    setDefaultCpu(initial.defaultCpu);
    setDefaultMemory(initial.defaultMemory);
    // initial is a fresh object every render; key on its scalar fields.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial.maxAppInstances, initial.maxWorkspaces, initial.cpu, initial.memory, initial.defaultCpu, initial.defaultMemory]);

  const setQuota = useMutation(
    trpc.admin.environments.setQuota.mutationOptions({
      onSuccess: () => {
        toast.success("Saved.");
        onSaved();
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const submit = () => {
    setQuota.mutate({
      envName,
      maxAppInstances: parseInt(maxAppInstances, 10) || 0,
      maxWorkspaces: parseInt(maxWorkspaces, 10) || 0,
      cpu,
      memory,
      defaultCpu,
      defaultMemory,
    });
  };

  return (
    <DhCard padding={18}>
      <SectionHeader
        title="Quota & resource defaults"
        eyebrow="leave blank to use operator defaults"
        dense
      />
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, marginTop: 4 }}>
        <Labeled label="Max app instances" hint="0 = unlimited">
          <DhInput value={maxAppInstances} onChange={setMaxAppInstances} mono />
        </Labeled>
        <Labeled label="Max workspaces" hint="0 = unlimited">
          <DhInput value={maxWorkspaces} onChange={setMaxWorkspaces} mono />
        </Labeled>
        <Labeled label="Env CPU cap" hint="ResourceQuota hard.limits.cpu">
          <DhInput value={cpu} onChange={setCpu} placeholder={defaults.cpu} mono />
        </Labeled>
        <Labeled label="Env memory cap" hint="ResourceQuota hard.limits.memory">
          <DhInput value={memory} onChange={setMemory} placeholder={defaults.memory} mono />
        </Labeled>
        <Labeled
          label="Default container CPU"
          hint="LimitRange default + defaultRequest"
        >
          <DhInput value={defaultCpu} onChange={setDefaultCpu} placeholder={defaults.defaultCpu} mono />
        </Labeled>
        <Labeled
          label="Default container memory"
          hint="LimitRange default + defaultRequest"
        >
          <DhInput value={defaultMemory} onChange={setDefaultMemory} placeholder={defaults.defaultMemory} mono />
        </Labeled>
      </div>
      <div style={{ marginTop: 14, display: "flex", justifyContent: "flex-end" }}>
        <DhButton
          variant="primary"
          onClick={submit}
          disabled={setQuota.isPending}
        >
          {setQuota.isPending ? "Saving…" : "Save quota"}
        </DhButton>
      </div>
    </DhCard>
  );
}

function Labeled({
  label,
  hint,
  children,
}: {
  label: string;
  hint: string;
  children: React.ReactNode;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <label style={{ fontSize: 12, fontWeight: 600, color: "var(--fg)" }}>{label}</label>
      <span style={{ fontSize: 11, color: "var(--fg-subtle)" }}>{hint}</span>
      {children}
    </div>
  );
}

function ResourceList({
  items,
}: {
  items: Array<{
    name: string;
    phase: string;
    ready: boolean;
    url: string;
    detail: string;
    href?: Route;
  }>;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      {items.map((it) => (
        <div
          key={it.name}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "8px 10px",
            background: "var(--bg-sunken)",
            borderRadius: 6,
            fontSize: 13,
            borderLeft: "2px solid transparent",
          }}
          className={it.href ? "dh-row-hover-accent" : undefined}
        >
          <span style={{ flex: 1, minWidth: 0 }}>
            {it.href ? (
              <Link
                href={it.href}
                style={{
                  fontFamily: "var(--font-mono)",
                  fontWeight: 500,
                  color: "var(--fg)",
                  textDecoration: "none",
                }}
              >
                {it.name}
              </Link>
            ) : (
              <span style={{ fontFamily: "var(--font-mono)", fontWeight: 500 }}>{it.name}</span>
            )}
            {it.detail && (
              <span style={{ marginLeft: 8, fontSize: 11.5, color: "var(--fg-subtle)" }}>{it.detail}</span>
            )}
          </span>
          {it.url && (
            <a
              href={it.url}
              target="_blank"
              rel="noreferrer"
              style={{ fontSize: 11.5, color: "var(--accent)", fontFamily: "var(--font-mono)" }}
            >
              {safeHost(it.url)}
            </a>
          )}
          <Badge variant={it.ready ? "accent" : "default"}>{it.phase || "—"}</Badge>
        </div>
      ))}
    </div>
  );
}

function Cell({
  label,
  children,
  mono,
}: {
  label: string;
  children: React.ReactNode;
  mono?: boolean;
}) {
  return (
    <>
      <div
        style={{
          fontSize: 11,
          color: "var(--fg-subtle)",
          fontWeight: 600,
          textTransform: "uppercase",
          letterSpacing: "0.06em",
        }}
      >
        {label}
      </div>
      <div style={{ fontSize: 13, color: "var(--fg)", fontFamily: mono ? "var(--font-mono)" : undefined }}>
        {children}
      </div>
    </>
  );
}

function Muted({ children }: { children: React.ReactNode }) {
  return <div style={{ fontSize: 12.5, color: "var(--fg-subtle)" }}>{children}</div>;
}

function Badge({
  children,
  variant = "default",
}: {
  children: React.ReactNode;
  variant?: "default" | "accent" | "danger";
}) {
  const colors = {
    default: { bg: "var(--bg-elev)", fg: "var(--fg-muted)", border: "var(--border)" },
    accent: { bg: "color-mix(in oklch, var(--accent) 12%, transparent)", fg: "var(--accent)", border: "color-mix(in oklch, var(--accent) 35%, transparent)" },
    danger: { bg: "color-mix(in oklch, var(--status-failed) 12%, transparent)", fg: "var(--status-failed)", border: "color-mix(in oklch, var(--status-failed) 35%, transparent)" },
  }[variant];
  return (
    <span
      style={{
        display: "inline-block",
        fontSize: 11.5,
        padding: "1px 7px",
        background: colors.bg,
        color: colors.fg,
        border: `1px solid ${colors.border}`,
        borderRadius: 999,
        fontWeight: 600,
      }}
    >
      {children}
    </span>
  );
}
