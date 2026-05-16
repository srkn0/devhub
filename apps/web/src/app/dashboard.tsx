"use client";

import { Icon, type IconName } from "@devhub/ui/components/icon";
import { Avatar, SectionHeader, Tag } from "@devhub/ui/components/dh-atoms";
import { DhButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { PhasePill } from "@devhub/ui/components/phase-pill";
import { relTime, TIME } from "@devhub/ui/lib/time";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { authClient } from "@/lib/auth-client";
import { trpc } from "@/utils/trpc";

type ActivityFilter = "All" | "Errors" | "Mine";

const ACTION_META: Record<string, { icon: IconName; label: string; level: "info" | "error" | "success" }> = {
  "env.create": { icon: "plus", label: "created environment", level: "info" },
  "env.delete": { icon: "trash", label: "deleted environment", level: "info" },
  "env.member.add": { icon: "users", label: "added member to", level: "info" },
  "env.member.remove": { icon: "users", label: "removed member from", level: "info" },
  "env.member.leave": { icon: "arrowRight", label: "left", level: "info" },
  "instance.create": { icon: "server", label: "deployed", level: "info" },
  "instance.delete": { icon: "trash", label: "deleted instance", level: "info" },
  "instance.restart": { icon: "restart", label: "restarted", level: "info" },
  "workspace.create": { icon: "workspace", label: "created workspace", level: "info" },
  "workspace.delete": { icon: "trash", label: "deleted workspace", level: "info" },
  "workspace.restart": { icon: "restart", label: "restarted workspace", level: "info" },
  "template.create": { icon: "template", label: "created template", level: "info" },
  "template.delete": { icon: "trash", label: "deleted template", level: "info" },
};

function metaFor(action: string) {
  return (
    ACTION_META[action] || {
      icon: "info" as IconName,
      label: action.replace(/\./g, " "),
      level: "info" as const,
    }
  );
}

export function Dashboard() {
  const { data: session } = authClient.useSession();
  const activeOrgId = session?.session?.activeOrganizationId;
  const envs = useQuery(trpc.environment.list.queryOptions());
  const activeEnv = envs.data?.find((e) => e.orgId === activeOrgId);
  const activeEnvName = activeEnv?.name ?? null;

  const instances = useQuery({
    ...trpc.appInstance.list.queryOptions(),
    enabled: !!activeOrgId,
    refetchInterval: (q) => {
      const data = q.state.data as { phase: string }[] | undefined;
      return data?.some((i) => i.phase === "Provisioning") ? 5000 : 30000;
    },
  });
  const workspaces = useQuery({
    ...trpc.workspace.list.queryOptions(),
    enabled: !!activeOrgId,
    refetchInterval: (q) => {
      const data = q.state.data as { phase: string }[] | undefined;
      return data?.some((w) => w.phase === "Provisioning") ? 5000 : 30000;
    },
  });
  const members = useQuery({
    ...trpc.environment.listMembers.queryOptions({ name: activeEnvName ?? "" }),
    enabled: !!activeEnvName,
  });
  const audit = useQuery({
    ...trpc.audit.list.queryOptions({ envName: activeEnvName ?? undefined, limit: 50 }),
    enabled: !!session?.user,
  });

  const totals = useMemo(() => {
    const all = [...(instances.data ?? []), ...(workspaces.data ?? [])];
    const ready = all.filter((x) => x.phase === "Ready").length;
    const provisioning = all.filter((x) => x.phase === "Provisioning").length;
    const failed = all.filter((x) => x.phase === "Failed").length;
    return { total: all.length, ready, provisioning, failed };
  }, [instances.data, workspaces.data]);

  if (!activeOrgId) {
    return (
      <DhCard padding={36}>
        <div style={{ textAlign: "center", color: "var(--fg-muted)", lineHeight: 1.5 }}>
          <p style={{ margin: 0, marginBottom: 12, fontSize: 14, fontWeight: 600, color: "var(--fg)" }}>
            No active environment selected.
          </p>
          <p style={{ margin: 0, marginBottom: 18, fontSize: 13 }}>
            Switch to one using the selector in the sidebar, or create your own.
          </p>
          <Link href="/onboarding" style={{ textDecoration: "none" }}>
            <DhButton variant="primary" icon="plus">
              Get started
            </DhButton>
          </Link>
        </div>
      </DhCard>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <PageHeader
        eyebrow={activeEnv?.namespaceName ?? ""}
        title="What changed"
        subtitle="A live stream of what your team and the operator have done."
        actions={
          <Link href="/app-instances/new" style={{ textDecoration: "none" }}>
            <DhButton variant="primary" icon="plus">
              Deploy app
            </DhButton>
          </Link>
        }
      />

      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.45fr) minmax(0, 1fr)", gap: 18, alignItems: "start" }}>
        {/* LEFT — live stream */}
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 10 }}>
            <MiniStat label="Workloads" value={totals.total} accent />
            <MiniStat label="Ready" value={totals.ready} color="var(--status-ready)" />
            <MiniStat label="Provisioning" value={totals.provisioning} color="var(--status-prov)" />
            <MiniStat label="Failed" value={totals.failed} color="var(--status-failed)" />
          </div>

          <ActivityStream
            entries={audit.data ?? []}
            isLoading={audit.isLoading}
            currentUserId={session?.user?.id}
          />
        </div>

        {/* RIGHT — current state */}
        <div style={{ display: "flex", flexDirection: "column", gap: 18, position: "sticky", top: 0 }}>
          <ActiveWorkloads
            instances={instances.data ?? []}
            workspaces={workspaces.data ?? []}
          />
          <MembersCard envName={activeEnvName ?? ""} members={members.data ?? []} />
        </div>
      </div>
    </div>
  );
}

/* ─── PageHeader ─── */

function PageHeader({
  eyebrow,
  title,
  subtitle,
  actions,
}: {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
}) {
  return (
    <div style={{ display: "flex", alignItems: "flex-end", justifyContent: "space-between", gap: 16, marginBottom: 4 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
        {eyebrow && (
          <span
            style={{
              fontSize: 11,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
              color: "var(--fg-subtle)",
              fontWeight: 600,
            }}
          >
            {eyebrow}
          </span>
        )}
        <h1 style={{ margin: 0, fontSize: 24, fontWeight: 600, letterSpacing: "-0.02em", lineHeight: 1.1 }}>
          {title}
        </h1>
        {subtitle && <p style={{ margin: 0, fontSize: 13.5, color: "var(--fg-muted)", lineHeight: 1.45 }}>{subtitle}</p>}
      </div>
      {actions && <div style={{ display: "flex", gap: 8, alignItems: "center", flexShrink: 0 }}>{actions}</div>}
    </div>
  );
}

/* ─── MiniStat ─── */

function MiniStat({ label, value, color, accent }: { label: string; value: number; color?: string; accent?: boolean }) {
  return (
    <DhCard padding={12} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <span
        style={{
          fontSize: 11,
          color: "var(--fg-subtle)",
          fontWeight: 500,
          textTransform: "uppercase",
          letterSpacing: "0.05em",
        }}
      >
        {label}
      </span>
      <span
        style={{
          fontSize: 22,
          fontWeight: 600,
          letterSpacing: "-0.02em",
          color: accent ? "var(--accent)" : color || "var(--fg)",
          fontVariantNumeric: "tabular-nums",
        }}
      >
        {value}
      </span>
    </DhCard>
  );
}

/* ─── ActivityStream ─── */

interface AuditEntry {
  id: string;
  action: string;
  resourceId: string;
  metadata: unknown;
  createdAt: string;
  actor: { id: string; name: string; email: string; isYou: boolean };
}

function ActivityStream({
  entries,
  isLoading,
  currentUserId,
}: {
  entries: AuditEntry[];
  isLoading: boolean;
  currentUserId?: string;
}) {
  const [filter, setFilter] = useState<ActivityFilter>("All");
  const filtered = useMemo(() => {
    return entries.filter((e) => {
      if (filter === "Mine") return e.actor.id === currentUserId;
      if (filter === "Errors") return e.action.includes("fail") || e.action.includes("error");
      return true;
    });
  }, [entries, filter, currentUserId]);

  const today = filtered.filter((e) => Date.now() - new Date(e.createdAt).getTime() < TIME.DAY);
  const earlier = filtered.filter((e) => Date.now() - new Date(e.createdAt).getTime() >= TIME.DAY);

  return (
    <DhCard padding={0}>
      <div
        style={{
          padding: "14px 16px",
          borderBottom: "1px solid var(--border)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <span style={{ fontSize: 13.5, fontWeight: 600, letterSpacing: "-0.01em" }}>Live stream</span>
          <span style={{ fontSize: 11.5, color: "var(--fg-subtle)" }}>Audit log + Kubernetes events</span>
        </div>
        <div style={{ display: "flex", gap: 4, padding: 3, background: "var(--bg-sunken)", borderRadius: 6 }}>
          {(["All", "Errors", "Mine"] as ActivityFilter[]).map((t) => {
            const active = filter === t;
            return (
              <button
                key={t}
                type="button"
                onClick={() => setFilter(t)}
                style={{
                  padding: "5px 10px",
                  fontSize: 11.5,
                  fontWeight: 500,
                  borderRadius: 4,
                  background: active ? "var(--bg-elev)" : "transparent",
                  color: active ? "var(--fg)" : "var(--fg-muted)",
                  boxShadow: active ? "var(--shadow-1)" : "none",
                  border: 0,
                  cursor: "pointer",
                }}
              >
                {t}
              </button>
            );
          })}
        </div>
      </div>

      <div style={{ padding: "0 16px" }}>
        {isLoading && (
          <div style={{ padding: "28px 0", textAlign: "center", color: "var(--fg-subtle)", fontSize: 13 }}>
            Loading…
          </div>
        )}
        {!isLoading && filtered.length === 0 && (
          <div style={{ padding: "32px 0", textAlign: "center", color: "var(--fg-subtle)", fontSize: 13 }}>
            No activity to show.
            <br />
            <span style={{ fontSize: 11.5 }}>
              Activity from instance/workspace deploys will land here in a follow-up.
            </span>
          </div>
        )}
        <ActivityGroup label="Today" entries={today} />
        <ActivityGroup label="Yesterday & earlier" entries={earlier} />
      </div>
    </DhCard>
  );
}

function ActivityGroup({ label, entries }: { label: string; entries: AuditEntry[] }) {
  if (entries.length === 0) return null;
  return (
    <>
      <div
        style={{
          padding: "12px 0 6px",
          fontSize: 11,
          color: "var(--fg-subtle)",
          fontWeight: 600,
          textTransform: "uppercase",
          letterSpacing: "0.08em",
        }}
      >
        {label}
      </div>
      {entries.map((e) => (
        <ActivityRow key={e.id} entry={e} />
      ))}
    </>
  );
}

function ActivityRow({ entry }: { entry: AuditEntry }) {
  const meta = metaFor(entry.action);
  const bg =
    meta.level === "success"
      ? "var(--status-ready-bg)"
      : meta.level === "error"
        ? "var(--status-failed-bg)"
        : "var(--bg-sunken)";
  const color =
    meta.level === "success"
      ? "var(--status-ready)"
      : meta.level === "error"
        ? "var(--status-failed)"
        : "var(--fg-muted)";
  return (
    <div
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: 10,
        padding: "10px 0",
        borderBottom: "1px solid var(--border)",
      }}
    >
      <div
        style={{
          width: 26,
          height: 26,
          borderRadius: 999,
          flexShrink: 0,
          marginTop: 1,
          background: bg,
          color,
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Icon name={meta.icon} size={13} />
      </div>
      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
        <div style={{ fontSize: 12.5, lineHeight: 1.45 }}>
          <span style={{ fontWeight: 600, color: "var(--fg)" }}>
            {entry.actor.isYou ? "you" : entry.actor.name.split(/\s+/)[0] || entry.actor.email}
          </span>{" "}
          <span style={{ color: "var(--fg-muted)" }}>{meta.label}</span>{" "}
          <span style={{ fontWeight: 600, fontFamily: "var(--font-mono)", fontSize: 11.5, color: "var(--fg)" }}>
            {entry.resourceId}
          </span>
        </div>
        <div style={{ fontSize: 11, color: "var(--fg-subtle)" }}>{relTime(entry.createdAt)}</div>
      </div>
    </div>
  );
}

/* ─── Right column: Active workloads ─── */

interface InstanceRow {
  name: string;
  phase: string;
  templateRef: string;
}
interface WorkspaceRow {
  name: string;
  phase: string;
}

function ActiveWorkloads({
  instances,
  workspaces,
}: {
  instances: InstanceRow[];
  workspaces: WorkspaceRow[];
}) {
  const router = useRouter();
  const rows = [
    ...instances.map((i) => ({ kind: "instance" as const, name: i.name, phase: i.phase })),
    ...workspaces.map((w) => ({ kind: "workspace" as const, name: w.name, phase: w.phase })),
  ].slice(0, 8);

  return (
    <DhCard padding={16}>
      <SectionHeader
        title="Active workloads"
        eyebrow="Now"
        action={
          <Link href="/app-instances" style={{ textDecoration: "none" }}>
            <DhButton size="sm" variant="ghost" iconRight="arrowRight">
              Open
            </DhButton>
          </Link>
        }
      />
      <div style={{ display: "flex", flexDirection: "column" }}>
        {rows.length === 0 && (
          <div style={{ padding: "14px 0", fontSize: 12.5, color: "var(--fg-subtle)" }}>
            Nothing running yet.
          </div>
        )}
        {rows.map((row) => (
          <button
            key={row.kind + "-" + row.name}
            type="button"
            onClick={() =>
              router.push(
                (row.kind === "workspace"
                  ? `/workspaces/${encodeURIComponent(row.name)}`
                  : `/app-instances/${encodeURIComponent(row.name)}`) as never,
              )
            }
            style={{
              display: "flex",
              alignItems: "center",
              gap: 9,
              padding: "9px 0",
              borderTop: "1px solid var(--border)",
              width: "100%",
              textAlign: "left",
              background: "transparent",
              border: 0,
              borderTopWidth: 1,
              borderTopStyle: "solid",
              borderTopColor: "var(--border)",
              cursor: "pointer",
            }}
          >
            <Icon name={row.kind === "workspace" ? "workspace" : "server"} size={13} color="var(--fg-subtle)" />
            <span
              style={{
                flex: 1,
                minWidth: 0,
                fontSize: 12.5,
                fontWeight: 500,
                fontFamily: "var(--font-mono)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {row.name}
            </span>
            <PhasePill phase={row.phase} size="sm" showDot />
          </button>
        ))}
      </div>
    </DhCard>
  );
}

/* ─── Right column: Members ─── */

interface MemberRow {
  memberId: string;
  email: string;
  name: string | null;
  role: string;
}

function MembersCard({ envName, members }: { envName: string; members: MemberRow[] }) {
  return (
    <DhCard padding={16}>
      <SectionHeader
        title="Members"
        eyebrow={envName ? `${envName} team` : "Team"}
        action={
          envName ? (
            <Link href={`/environments/${encodeURIComponent(envName)}` as never} style={{ textDecoration: "none" }}>
              <DhButton size="sm" variant="ghost" iconRight="arrowRight">
                Manage
              </DhButton>
            </Link>
          ) : undefined
        }
      />
      <div style={{ display: "flex", flexDirection: "column" }}>
        {members.length === 0 && (
          <div style={{ padding: "14px 0", fontSize: 12.5, color: "var(--fg-subtle)" }}>
            No members yet.
          </div>
        )}
        {members.slice(0, 5).map((m) => (
          <div
            key={m.memberId}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              padding: "8px 0",
              borderTop: "1px solid var(--border)",
            }}
          >
            <Avatar name={m.name || m.email} size={26} />
            <span style={{ flex: 1, minWidth: 0, fontSize: 12.5, fontWeight: 500 }}>
              {m.name || m.email}
            </span>
            <Tag size="sm" color={m.role === "owner" ? "accent" : undefined}>
              {m.role}
            </Tag>
          </div>
        ))}
      </div>
    </DhCard>
  );
}
