"use client";

import { SectionHeader } from "@devhub/ui/components/dh-atoms";
import { DhButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { PageHeader } from "@devhub/ui/components/page-header";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { Route } from "next";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { trpc } from "@/utils/trpc";

export default function AdminInstanceDetailClient({
  envName,
  name,
}: {
  envName: string;
  name: string;
}) {
  const router = useRouter();
  const q = useQuery(trpc.admin.instances.getByEnv.queryOptions({ envName, name }));
  const deleteMutation = useMutation(
    trpc.admin.instances.delete.mutationOptions({
      onSuccess: () => {
        toast.success(`Deleted ${name}`);
        router.push("/admin/instances");
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState message={q.error.message} />;
  if (!q.data) return null;
  const i = q.data;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18, maxWidth: 1080, margin: "0 auto" }}>
      <PageHeader
        title={i.name}
        subtitle={
          <BreadcrumbBack envName={i.envName} backHref="/admin/instances" backLabel="All app instances" />
        }
        actions={
          <DhButton
            variant="danger"
            disabled={deleteMutation.isPending}
            onClick={() => {
              if (window.confirm(`Delete AppInstance "${name}"? Cascades to its Deployment / Service / PVC / Secret.`)) {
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
        <div style={{ display: "grid", gridTemplateColumns: "180px 1fr", rowGap: 8, columnGap: 16, fontSize: 13 }}>
          <Cell label="Environment">
            <Link href={`/admin/environments/${i.envName}`} style={{ color: "var(--accent)" }}>
              {i.envName}
            </Link>
          </Cell>
          <Cell label="Namespace" mono>
            {i.namespace}
          </Cell>
          <Cell label="Template ref" mono>
            {i.spec.templateRef || <Muted>—</Muted>}
          </Cell>
          <Cell label="Storage override" mono>
            {i.spec.storage || <Muted>(default)</Muted>}
          </Cell>
          <Cell label="Phase">
            <Badge variant={i.status.ready ? "accent" : "default"}>{i.status.phase || "—"}</Badge>
          </Cell>
          <Cell label="Ready">{i.status.ready ? "Yes" : <Muted>No</Muted>}</Cell>
          <Cell label="Observed generation" mono>
            {i.status.observedGeneration ?? <Muted>—</Muted>}
          </Cell>
          <Cell label="URL">
            {i.status.url ? (
              <a href={i.status.url} target="_blank" rel="noreferrer" style={{ color: "var(--accent)", fontFamily: "var(--font-mono)" }}>
                {i.status.url}
              </a>
            ) : (
              <Muted>(not exposed)</Muted>
            )}
          </Cell>
          <Cell label="Credentials secret" mono>
            {i.status.credentialsSecret || <Muted>—</Muted>}
          </Cell>
          <Cell label="Created">{new Date(i.createdAt).toISOString().slice(0, 19).replace("T", " ")}</Cell>
        </div>
      </DhCard>

      {i.spec.envOverrides.length > 0 && (
        <DhCard padding={18}>
          <SectionHeader title="Env overrides" dense />
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {i.spec.envOverrides.map((e) => (
              <div
                key={e.name}
                style={{
                  display: "flex",
                  gap: 12,
                  padding: "6px 10px",
                  fontSize: 12.5,
                  fontFamily: "var(--font-mono)",
                  background: "var(--bg-sunken)",
                  borderRadius: 6,
                }}
              >
                <span style={{ minWidth: 200, color: "var(--fg-muted)" }}>{e.name}</span>
                <span style={{ flex: 1 }}>{e.value}</span>
              </div>
            ))}
          </div>
        </DhCard>
      )}

      <ConditionsCard conditions={i.status.conditions} />
      <RecentAuditCard auditEvents={i.recentAudit} />
    </div>
  );
}

function BreadcrumbBack({
  envName,
  backHref,
  backLabel,
}: {
  envName: string;
  backHref: Route;
  backLabel: string;
}) {
  return (
    <span>
      <Link href={backHref} style={{ color: "var(--accent)" }}>
        ← {backLabel}
      </Link>
      <span style={{ marginLeft: 12, color: "var(--fg-subtle)" }}>
        env:{" "}
        <Link href={`/admin/environments/${envName}`} style={{ color: "var(--fg-muted)" }}>
          {envName}
        </Link>
      </span>
    </span>
  );
}

function ConditionsCard({
  conditions,
}: {
  conditions: Array<{ type: string; status: string; reason?: string; message?: string; lastTransitionTime?: string }>;
}) {
  if (conditions.length === 0) return null;
  return (
    <DhCard padding={18}>
      <SectionHeader title="Conditions" dense />
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        {conditions.map((c) => (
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
            <Badge variant={c.status === "True" ? "accent" : c.status === "False" ? "danger" : "default"}>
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
  );
}

function RecentAuditCard({
  auditEvents,
}: {
  auditEvents: Array<{ id: string; userId: string | null; action: string; createdAt: Date | string }>;
}) {
  if (auditEvents.length === 0) return null;
  return (
    <DhCard padding={18}>
      <SectionHeader title="Recent activity (last 20)" dense />
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        {auditEvents.map((a) => (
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

function Loading() {
  return <div style={{ padding: 16, fontSize: 13, color: "var(--fg-subtle)" }}>Loading…</div>;
}
function ErrorState({ message }: { message: string }) {
  return <div style={{ padding: 16, fontSize: 13, color: "var(--status-failed)" }}>{message}</div>;
}
