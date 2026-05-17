"use client";

import { DhButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { PageHeader } from "@devhub/ui/components/page-header";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import { trpc } from "@/utils/trpc";

type EnvRow = {
  envName: string;
  orgName: string;
  memberCount: number;
  maxAppInstances: number;
  maxWorkspaces: number;
  phase?: string;
  namespace?: string;
};

export default function AdminEnvironmentsClient() {
  const queryClient = useQueryClient();
  const envsQuery = useQuery(trpc.admin.environments.listAll.queryOptions());
  const invalidate = () => queryClient.invalidateQueries({ queryKey: trpc.admin.environments.listAll.queryKey() });

  const setQuotaMutation = useMutation(
    trpc.admin.environments.setQuota.mutationOptions({
      onSuccess: () => {
        invalidate();
        toast.success("Quota updated");
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const deleteMutation = useMutation(
    trpc.admin.environments.delete.mutationOptions({
      onSuccess: (_d, vars) => {
        invalidate();
        toast.success(`Deleted ${vars.envName}`);
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18, maxWidth: 1080, margin: "0 auto" }}>
      <PageHeader title="Environments" subtitle="Platform-wide environment management + quota editing." />

      <DhCard padding={0}>
        {envsQuery.isLoading ? (
          <div style={{ padding: 16, fontSize: 12, color: "var(--fg-subtle)" }}>Loading…</div>
        ) : (envsQuery.data?.length ?? 0) === 0 ? (
          <div style={{ padding: 16, fontSize: 12, color: "var(--fg-subtle)" }}>No environments yet.</div>
        ) : (
          <div>
            {envsQuery.data?.map((e) => (
              <EnvironmentRow
                key={e.envName}
                env={e}
                onSave={(maxAppInstances, maxWorkspaces) =>
                  setQuotaMutation.mutate({
                    envName: e.envName,
                    maxAppInstances,
                    maxWorkspaces,
                  })
                }
                onDelete={() => {
                  if (
                    window.confirm(
                      `Delete environment "${e.envName}"?\n\nThis removes the K8s CR (cascades to namespace + all owned resources), every membership, and the DB rows. Irreversible.`,
                    )
                  ) {
                    deleteMutation.mutate({ envName: e.envName });
                  }
                }}
                saving={setQuotaMutation.isPending && setQuotaMutation.variables?.envName === e.envName}
                deleting={deleteMutation.isPending && deleteMutation.variables?.envName === e.envName}
              />
            ))}
          </div>
        )}
      </DhCard>
    </div>
  );
}

function EnvironmentRow({
  env,
  onSave,
  onDelete,
  saving,
  deleting,
}: {
  env: EnvRow;
  onSave: (maxAppInstances: number, maxWorkspaces: number) => void;
  onDelete: () => void;
  saving: boolean;
  deleting: boolean;
}) {
  const [maxApp, setMaxApp] = useState(env.maxAppInstances.toString());
  const [maxWs, setMaxWs] = useState(env.maxWorkspaces.toString());
  const dirty =
    parseInt(maxApp, 10) !== env.maxAppInstances ||
    parseInt(maxWs, 10) !== env.maxWorkspaces;

  return (
    // Same row-hover treatment as /admin/users: accent left-border + bg
    // tint to advertise that the row is a click target (name links to
    // the env detail). Form fields and Save button keep their own click
    // semantics.
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 14,
        padding: "12px 14px",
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
        <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
          <Link
            href={`/admin/environments/${env.envName}`}
            style={{ fontSize: 13.5, fontWeight: 600, color: "var(--fg)", textDecoration: "none" }}
          >
            {env.envName}
          </Link>
          <span style={{ fontSize: 11.5, color: "var(--fg-subtle)" }}>
            {env.memberCount} member{env.memberCount === 1 ? "" : "s"}
            {env.phase ? ` · ${env.phase}` : ""}
            {env.namespace ? ` · ${env.namespace}` : ""}
          </span>
        </div>
      </div>

      <QuotaField label="Max app instances" value={maxApp} onChange={setMaxApp} />
      <QuotaField label="Max workspaces" value={maxWs} onChange={setMaxWs} />

      <DhButton
        size="sm"
        variant="primary"
        disabled={!dirty || saving || !isInt(maxApp) || !isInt(maxWs)}
        onClick={() => onSave(parseInt(maxApp, 10), parseInt(maxWs, 10))}
      >
        {saving ? "Saving…" : "Save"}
      </DhButton>
      <DhButton size="sm" variant="danger" disabled={deleting} onClick={onDelete}>
        {deleting ? "Deleting…" : "Delete"}
      </DhButton>
    </div>
  );
}

function isInt(s: string): boolean {
  return /^\d+$/.test(s);
}

function QuotaField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 90 }}>
      <label style={{ fontSize: 10.5, color: "var(--fg-subtle)", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.06em" }}>
        {label}
      </label>
      <input
        type="text"
        inputMode="numeric"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{
          height: 30,
          padding: "0 8px",
          fontSize: 12,
          background: "var(--bg-elev)",
          border: "1px solid var(--border)",
          borderRadius: "var(--r-2)",
          color: "var(--fg)",
          fontVariantNumeric: "tabular-nums",
          width: "100%",
        }}
      />
    </div>
  );
}
