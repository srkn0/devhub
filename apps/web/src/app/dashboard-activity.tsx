"use client";

import { Icon, type IconName } from "@devhub/ui/components/icon";
import { DhCard } from "@devhub/ui/components/dh-card";
import { Row, Stack } from "@devhub/ui/components/layout";
import { relTime, TIME } from "@devhub/ui/lib/time";
import { useMemo, useState } from "react";

// Audit + Kubernetes-event stream rendered on /dashboard. Extracted from
// dashboard.tsx so the main file stays under ~400 lines and so the filter +
// grouping state doesn't trigger re-renders of the rest of the dashboard.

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

export interface AuditEntry {
  id: string;
  action: string;
  resourceId: string;
  metadata: unknown;
  createdAt: string;
  actor: { id: string; name: string; email: string; isYou: boolean };
}

export function ActivityStream({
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
      <Row justify="between" style={{ padding: "14px 16px", borderBottom: "1px solid var(--border)" }}>
        <Stack gap={2}>
          <span style={{ fontSize: 13.5, fontWeight: 600, letterSpacing: "-0.01em" }}>Live stream</span>
          <span style={{ fontSize: 11.5, color: "var(--fg-subtle)" }}>Audit log + Kubernetes events</span>
        </Stack>
        <Row gap={4} style={{ padding: 3, background: "var(--bg-sunken)", borderRadius: 6 }}>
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
        </Row>
      </Row>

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
    <Row align="start" gap={10} style={{ padding: "10px 0", borderBottom: "1px solid var(--border)" }}>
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
      <Stack gap={2} style={{ flex: 1, minWidth: 0 }}>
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
      </Stack>
    </Row>
  );
}
