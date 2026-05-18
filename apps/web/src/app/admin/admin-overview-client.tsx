"use client";

import { SectionHeader } from "@devhub/ui/components/dh-atoms";
import { DhCard } from "@devhub/ui/components/dh-card";
import { PageHeader } from "@devhub/ui/components/page-header";
import { useQuery } from "@tanstack/react-query";
import type { Route } from "next";
import Link from "next/link";

import { trpc } from "@/utils/trpc";

export default function AdminOverviewClient() {
  const stats = useQuery(trpc.admin.overview.stats.queryOptions());

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24, maxWidth: 1080, margin: "0 auto" }}>
      <PageHeader
        title="Admin overview"
        subtitle="Platform-wide view of users, environments, and recent activity."
      />

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
          gap: 12,
        }}
      >
        <StatCard label="Users" value={stats.data?.users} href="/admin/users" />
        <StatCard label="Environments" value={stats.data?.environments} href="/admin/environments" />
        <StatCard
          label="App instances"
          value={stats.data?.appInstances ?? "—"}
          href="/admin/instances"
          hint={stats.data?.appInstances === null ? "(K8s read failed)" : undefined}
        />
        <StatCard
          label="Workspaces"
          value={stats.data?.workspaces ?? "—"}
          href="/admin/workspaces"
          hint={stats.data?.workspaces === null ? "(K8s read failed)" : undefined}
        />
      </div>

      <DhCard padding={18}>
        <SectionHeader title="Recent audit events" dense />
        {stats.isLoading ? (
          <div style={{ fontSize: 12, color: "var(--fg-subtle)" }}>Loading…</div>
        ) : (stats.data?.recentAudit.length ?? 0) === 0 ? (
          <div style={{ fontSize: 12, color: "var(--fg-subtle)" }}>No events yet.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {stats.data?.recentAudit.map((e) => (
              <div
                key={e.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 12,
                  padding: "6px 10px",
                  fontSize: 12.5,
                  background: "var(--bg-sunken)",
                  borderRadius: 6,
                }}
              >
                <span style={{ fontFamily: "var(--font-mono)", color: "var(--fg-muted)", minWidth: 140 }}>
                  {new Date(e.createdAt).toISOString().slice(0, 19).replace("T", " ")}
                </span>
                <span style={{ fontWeight: 600 }}>{e.action}</span>
                <span style={{ color: "var(--fg-subtle)", fontFamily: "var(--font-mono)", fontSize: 11.5 }}>
                  {e.resourceId}
                </span>
              </div>
            ))}
          </div>
        )}
        <div style={{ marginTop: 12 }}>
          <Link href="/audit" style={{ fontSize: 12.5, color: "var(--accent)" }}>
            Open full audit log →
          </Link>
        </div>
      </DhCard>
    </div>
  );
}

function StatCard({
  label,
  value,
  href,
  hint,
}: {
  label: string;
  value: React.ReactNode;
  href?: Route;
  hint?: string;
}) {
  // Accent-colored border + slight lift on hover so clickable stat cards
  // read as interactive. DhCard's default `interactive` hover is just a
  // border-strong tint — that's too subtle for an overview tile.
  const body = (
    <DhCard
      padding={16}
      style={{
        height: "100%",
        cursor: href ? "pointer" : "default",
        transition: "border-color 120ms ease, box-shadow 120ms ease, transform 120ms ease",
      }}
      onMouseEnter={
        href
          ? (e) => {
              const el = e.currentTarget;
              el.style.borderColor = "var(--accent)";
              el.style.boxShadow = "var(--shadow-1)";
              el.style.transform = "translateY(-1px)";
            }
          : undefined
      }
      onMouseLeave={
        href
          ? (e) => {
              const el = e.currentTarget;
              el.style.borderColor = "";
              el.style.boxShadow = "";
              el.style.transform = "";
            }
          : undefined
      }
    >
      <div style={{ fontSize: 11, color: "var(--fg-subtle)", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.06em" }}>
        {label}
      </div>
      <div style={{ marginTop: 6, fontSize: 26, fontWeight: 600, color: "var(--fg)", fontVariantNumeric: "tabular-nums" }}>
        {value ?? "—"}
      </div>
      {hint && (
        <div style={{ marginTop: 2, fontSize: 10.5, color: "var(--fg-subtle)" }}>{hint}</div>
      )}
    </DhCard>
  );
  return href ? (
    <Link href={href} style={{ textDecoration: "none", color: "inherit" }}>
      {body}
    </Link>
  ) : (
    body
  );
}
