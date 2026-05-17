"use client";

import { SectionHeader } from "@devhub/ui/components/dh-atoms";
import { DhButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { PageHeader } from "@devhub/ui/components/page-header";
import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { trpc } from "@/utils/trpc";

export default function AdminWorkspaceDetailClient({
  envName,
  name,
}: {
  envName: string;
  name: string;
}) {
  const router = useRouter();
  const q = useQuery(trpc.admin.workspaces.getByEnv.queryOptions({ envName, name }));
  const deleteMutation = useMutation(
    trpc.admin.workspaces.delete.mutationOptions({
      onSuccess: () => {
        toast.success(`Deleted ${name}`);
        router.push("/admin/workspaces");
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  if (q.isLoading)
    return <div style={{ padding: 16, fontSize: 13, color: "var(--fg-subtle)" }}>Loading…</div>;
  if (q.error)
    return <div style={{ padding: 16, fontSize: 13, color: "var(--status-failed)" }}>{q.error.message}</div>;
  if (!q.data) return null;
  const w = q.data;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18, maxWidth: 1080, margin: "0 auto" }}>
      <PageHeader
        title={w.name}
        subtitle={
          <span>
            <Link href="/admin/workspaces" style={{ color: "var(--accent)" }}>
              ← All workspaces
            </Link>
            <span style={{ marginLeft: 12, color: "var(--fg-subtle)" }}>
              env:{" "}
              <Link href={`/admin/environments/${w.envName}`} style={{ color: "var(--fg-muted)" }}>
                {w.envName}
              </Link>
            </span>
          </span>
        }
        actions={
          <DhButton
            variant="danger"
            disabled={deleteMutation.isPending}
            onClick={() => {
              if (
                window.confirm(
                  `Delete Workspace "${name}"? Cascades to its Deployment + Service + PVC (config volume IS retained until manual cleanup of the PV).`,
                )
              ) {
                deleteMutation.mutate({ envName, name });
              }
            }}
          >
            {deleteMutation.isPending ? "Deleting…" : "Delete"}
          </DhButton>
        }
      />

      <DhCard padding={18}>
        <SectionHeader title="Spec + status" dense />
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "180px 1fr",
            rowGap: 8,
            columnGap: 16,
            fontSize: 13,
          }}
        >
          <Cell label="Environment">
            <Link href={`/admin/environments/${w.envName}`} style={{ color: "var(--accent)" }}>
              {w.envName}
            </Link>
          </Cell>
          <Cell label="Namespace" mono>
            {w.namespace}
          </Cell>
          <Cell label="SSH key secret" mono>
            {w.spec.sshKeySecretRef || <Muted>—</Muted>}
          </Cell>
          <Cell label="CPU request">
            {w.spec.resources.cpu || <Muted>(default)</Muted>}
          </Cell>
          <Cell label="Memory request">
            {w.spec.resources.memory || <Muted>(default)</Muted>}
          </Cell>
          <Cell label="Phase">
            <Badge variant={w.status.ready ? "accent" : "default"}>{w.status.phase || "—"}</Badge>
          </Cell>
          <Cell label="Ready">{w.status.ready ? "Yes" : <Muted>No</Muted>}</Cell>
          <Cell label="Observed generation" mono>
            {w.status.observedGeneration ?? <Muted>—</Muted>}
          </Cell>
          <Cell label="URL">
            {w.status.url ? (
              <a
                href={w.status.url}
                target="_blank"
                rel="noreferrer"
                style={{ color: "var(--accent)", fontFamily: "var(--font-mono)" }}
              >
                {w.status.url}
              </a>
            ) : (
              <Muted>(not exposed)</Muted>
            )}
          </Cell>
          <Cell label="Created">{new Date(w.createdAt).toISOString().slice(0, 19).replace("T", " ")}</Cell>
        </div>
      </DhCard>

      {w.spec.repositories.length > 0 && (
        <DhCard padding={18}>
          <SectionHeader title="Repositories" dense />
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {w.spec.repositories.map((r, idx) => (
              <div
                // Repository URLs may legally repeat; index disambiguates.
                key={`${r.url}-${idx}`}
                style={{
                  padding: "6px 10px",
                  fontSize: 12.5,
                  fontFamily: "var(--font-mono)",
                  background: "var(--bg-sunken)",
                  borderRadius: 6,
                }}
              >
                {r.url}
              </div>
            ))}
          </div>
        </DhCard>
      )}

      {w.status.conditions.length > 0 && (
        <DhCard padding={18}>
          <SectionHeader title="Conditions" dense />
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {w.status.conditions.map((c) => (
              <div
                key={c.type}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  padding: "6px 10px",
                  fontSize: 12.5,
                  background: "var(--bg-sunken)",
                  borderRadius: 6,
                }}
              >
                <span style={{ fontFamily: "var(--font-mono)", minWidth: 120, fontWeight: 500 }}>{c.type}</span>
                <Badge
                  variant={c.status === "True" ? "accent" : c.status === "False" ? "danger" : "default"}
                >
                  {c.status}
                </Badge>
                {c.reason && <span style={{ color: "var(--fg-muted)" }}>{c.reason}</span>}
                {c.message && (
                  <span style={{ flex: 1, color: "var(--fg-subtle)", fontSize: 11.5 }}>{c.message}</span>
                )}
              </div>
            ))}
          </div>
        </DhCard>
      )}

      {w.recentAudit.length > 0 && (
        <DhCard padding={18}>
          <SectionHeader title="Recent activity (last 20)" dense />
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {w.recentAudit.map((a) => (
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
                <span style={{ fontFamily: "var(--font-mono)", color: "var(--fg-muted)", minWidth: 140 }}>
                  {new Date(a.createdAt).toISOString().slice(0, 19).replace("T", " ")}
                </span>
                <span style={{ fontWeight: 600 }}>{a.action}</span>
                {a.userId && (
                  <Link
                    href={`/admin/users/${a.userId}`}
                    style={{ fontSize: 11.5, color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}
                  >
                    {a.userId}
                  </Link>
                )}
              </div>
            ))}
          </div>
        </DhCard>
      )}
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

function Muted({ children }: { children?: React.ReactNode }) {
  return <span style={{ color: "var(--fg-subtle)" }}>{children ?? "—"}</span>;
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
