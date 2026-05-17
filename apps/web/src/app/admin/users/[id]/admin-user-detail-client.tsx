"use client";

import { SectionHeader } from "@devhub/ui/components/dh-atoms";
import { DhCard } from "@devhub/ui/components/dh-card";
import { PageHeader } from "@devhub/ui/components/page-header";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";

import { trpc } from "@/utils/trpc";

export default function AdminUserDetailClient({ userId }: { userId: string }) {
  const detail = useQuery(trpc.admin.users.getById.queryOptions({ userId }));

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

  const { user, memberships, recentAudit } = detail.data;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18, maxWidth: 1080, margin: "0 auto" }}>
      <PageHeader
        title={user.name || user.email}
        subtitle={
          <span>
            <Link href="/admin/users" style={{ color: "var(--accent)" }}>
              ← All users
            </Link>
          </span>
        }
      />

      <DhCard padding={18}>
        <SectionHeader title="Profile" dense />
        <div style={{ display: "grid", gridTemplateColumns: "140px 1fr", rowGap: 8, columnGap: 16, fontSize: 13 }}>
          <Cell label="ID" mono>
            {user.id}
          </Cell>
          <Cell label="Email" mono>
            {user.email}
          </Cell>
          <Cell label="Role">
            <Badge variant={user.role === "admin" ? "accent" : "default"}>{user.role ?? "user"}</Badge>
          </Cell>
          <Cell label="Banned">
            {user.banned ? (
              <Badge variant="danger">{user.banReason || "Yes"}</Badge>
            ) : (
              <span style={{ color: "var(--fg-subtle)" }}>No</span>
            )}
          </Cell>
          <Cell label="Email verified">
            {user.emailVerified ? "Yes" : <span style={{ color: "var(--fg-subtle)" }}>No</span>}
          </Cell>
          <Cell label="Joined">{new Date(user.createdAt).toISOString().slice(0, 19).replace("T", " ")}</Cell>
        </div>
      </DhCard>

      <DhCard padding={18}>
        <SectionHeader
          title="Environments"
          eyebrow={`${memberships.length} membership${memberships.length === 1 ? "" : "s"}`}
          dense
        />
        {memberships.length === 0 ? (
          <div style={{ fontSize: 12.5, color: "var(--fg-subtle)" }}>Not a member of any environment.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {memberships.map((m) => (
              <div
                key={m.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 12,
                  padding: "8px 10px",
                  background: "var(--bg-sunken)",
                  borderRadius: 6,
                  fontSize: 13,
                }}
              >
                <span style={{ flex: 1 }}>
                  {m.envName ? (
                    <Link
                      href={`/admin/environments/${m.envName}`}
                      style={{ fontWeight: 600, color: "var(--fg)", textDecoration: "none" }}
                    >
                      {m.envName}
                    </Link>
                  ) : (
                    <span style={{ color: "var(--fg-subtle)" }}>(no environment row)</span>
                  )}
                  <span style={{ marginLeft: 8, fontSize: 11.5, color: "var(--fg-subtle)" }}>
                    org: {m.orgName}
                  </span>
                </span>
                <Badge variant={m.role === "owner" ? "accent" : "default"}>{m.role}</Badge>
                {m.maxAppInstances != null && (
                  <span style={{ fontSize: 11.5, color: "var(--fg-subtle)" }}>
                    quota: {m.maxAppInstances} apps · {m.maxWorkspaces} ws
                  </span>
                )}
                <span style={{ fontSize: 11.5, color: "var(--fg-subtle)" }}>
                  joined {new Date(m.joinedAt).toISOString().slice(0, 10)}
                </span>
              </div>
            ))}
          </div>
        )}
      </DhCard>

      <DhCard padding={18}>
        <SectionHeader title="Recent audit (last 30)" dense />
        {recentAudit.length === 0 ? (
          <div style={{ fontSize: 12.5, color: "var(--fg-subtle)" }}>No audit events.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {recentAudit.map((a) => (
              <div
                key={a.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 12,
                  padding: "6px 10px",
                  fontSize: 12,
                  background: "var(--bg-sunken)",
                  borderRadius: 6,
                }}
              >
                <span style={{ fontFamily: "var(--font-mono)", color: "var(--fg-muted)", minWidth: 140 }}>
                  {new Date(a.createdAt).toISOString().slice(0, 19).replace("T", " ")}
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
