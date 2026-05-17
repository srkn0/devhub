"use client";

import { DhCard } from "@devhub/ui/components/dh-card";
import { PageHeader } from "@devhub/ui/components/page-header";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";

import { trpc } from "@/utils/trpc";

export default function AdminInstancesListClient() {
  const q = useQuery(trpc.admin.instances.listAll.queryOptions());

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18, maxWidth: 1080, margin: "0 auto" }}>
      <PageHeader
        title="App instances"
        subtitle="Every AppInstance CR across every environment."
      />

      <DhCard padding={0}>
        {q.isLoading ? (
          <div style={{ padding: 16, fontSize: 12, color: "var(--fg-subtle)" }}>Loading…</div>
        ) : (q.data?.length ?? 0) === 0 ? (
          <div style={{ padding: 16, fontSize: 12, color: "var(--fg-subtle)" }}>No app instances.</div>
        ) : (
          <div>
            {q.data?.map((i) => (
              <div
                key={`${i.envName}/${i.name}`}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 12,
                  padding: "10px 14px",
                  borderBottom: "1px solid var(--border)",
                  borderLeft: "2px solid transparent",
                  transition: "background 120ms ease, border-left-color 120ms ease",
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = "var(--bg-hover)";
                  e.currentTarget.style.borderLeftColor = "var(--accent)";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = "";
                  e.currentTarget.style.borderLeftColor = "transparent";
                }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <Link
                    href={`/admin/instances/${i.envName}/${i.name}`}
                    style={{ fontSize: 13.5, fontWeight: 600, color: "var(--fg)", textDecoration: "none", fontFamily: "var(--font-mono)" }}
                  >
                    {i.name}
                  </Link>
                  <div style={{ fontSize: 11.5, color: "var(--fg-subtle)" }}>
                    env:{" "}
                    <Link
                      href={`/admin/environments/${i.envName}`}
                      style={{ color: "var(--fg-muted)" }}
                    >
                      {i.envName}
                    </Link>
                    {i.templateRef && ` · template: ${i.templateRef}`}
                  </div>
                </div>
                {i.url && (
                  <a
                    href={i.url}
                    target="_blank"
                    rel="noreferrer"
                    style={{ fontSize: 11.5, color: "var(--accent)", fontFamily: "var(--font-mono)" }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {new URL(i.url).host}
                  </a>
                )}
                <Badge variant={i.ready ? "accent" : "default"}>{i.phase || "—"}</Badge>
              </div>
            ))}
          </div>
        )}
      </DhCard>
    </div>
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
