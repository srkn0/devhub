"use client";

import { SectionHeader } from "@devhub/ui/components/dh-atoms";
import { DhCard } from "@devhub/ui/components/dh-card";
import { PageHeader } from "@devhub/ui/components/page-header";
import { useQuery } from "@tanstack/react-query";
import type { Route } from "next";
import Link from "next/link";

import { trpc } from "@/utils/trpc";

export default function AdminEnvDetailClient({ envName }: { envName: string }) {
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
        <SectionHeader title="Profile + quota" dense />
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
          <Cell label="Max app instances">{env.maxAppInstances}</Cell>
          <Cell label="Max workspaces">{env.maxWorkspaces}</Cell>
          <Cell label="Created">{new Date(env.createdAt).toISOString().slice(0, 19).replace("T", " ")}</Cell>
        </div>
      </DhCard>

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
            transition: "background 120ms ease, border-left-color 120ms ease",
          }}
          onMouseEnter={
            it.href
              ? (e) => {
                  e.currentTarget.style.background = "var(--bg-hover)";
                  e.currentTarget.style.borderLeftColor = "var(--accent)";
                }
              : undefined
          }
          onMouseLeave={
            it.href
              ? (e) => {
                  e.currentTarget.style.background = "var(--bg-sunken)";
                  e.currentTarget.style.borderLeftColor = "transparent";
                }
              : undefined
          }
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
              {new URL(it.url).host}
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
