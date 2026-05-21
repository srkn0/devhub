"use client";

import { EmptyState, SectionHeader, Tag } from "@devhub/ui/components/dh-atoms";
import { DhButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { DhInput } from "@devhub/ui/components/dh-input";
import { Icon } from "@devhub/ui/components/icon";
import { PageHeader } from "@devhub/ui/components/page-header";
import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import {
  EnvOverridesEditor,
  type EnvDraftRow,
  envRowsValid,
  trimEnvRows,
} from "@/components/env-overrides-editor";
import { href } from "@/lib/href";
import { slugify } from "@/lib/slug";
import { trpc } from "@/utils/trpc";

const SOURCE_ICON: Record<string, string> = {
  builtin: "cube",
  custom: "server",
  helm: "globe",
  manifest: "code",
};

const PRESET_SUMMARY: Record<string, string> = {
  postgres: "PostgreSQL with 1Gi PVC. Auto-generated credentials.",
  mysql: "MySQL 8 with 1Gi PVC. Root password generated.",
  mongodb: "MongoDB 7 with 1Gi PVC. Root password generated.",
  redis: "Standalone Redis. No auth. Internal-only.",
  nats: "Lightweight messaging. Internal-only.",
  rabbitmq: "RabbitMQ with management UI exposed.",
  elasticsearch: "Single-node Elasticsearch 8. 1Gi PVC.",
  minio: "S3-compatible object storage. Console exposed.",
};

export default function NewInstanceClient({ initialTemplate }: { initialTemplate: string | null }) {
  const router = useRouter();
  const templates = useQuery(trpc.appTemplate.list.queryOptions());
  const instances = useQuery(trpc.appInstance.list.queryOptions());

  const [selectedTemplate, setSelectedTemplate] = useState<string | null>(initialTemplate);
  const [instanceName, setInstanceName] = useState("");
  const [storageOverride, setStorageOverride] = useState("");
  const [envRows, setEnvRows] = useState<EnvDraftRow[]>([]);

  useEffect(() => {
    if (initialTemplate && !instanceName) setInstanceName(initialTemplate);
  }, [initialTemplate, instanceName]);

  const tpl = useMemo(
    () => templates.data?.find((t) => t.name === selectedTemplate) ?? null,
    [templates.data, selectedTemplate],
  );

  // Manifest templates can only back one instance per environment — their
  // inline YAML uses fixed resource names, so a second deploy collides. A
  // template already present in the instance list is off-limits for a redeploy.
  const deployedTemplateRefs = useMemo(
    () => new Set((instances.data ?? []).map((i) => i.templateRef)),
    [instances.data],
  );
  const blockingInstance =
    tpl?.sourceType === "manifest"
      ? ((instances.data ?? []).find((i) => i.templateRef === tpl.name) ?? null)
      : null;
  const manifestBlocked = !!blockingInstance;

  const createMutation = useMutation(
    trpc.appInstance.create.mutationOptions({
      onSuccess: (r) => {
        toast.success(`Deploying ${r.name}…`);
        router.push(href.appInstance(r.name));
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const canDeploy =
    !!selectedTemplate &&
    !!instanceName.match(/^[a-z0-9][a-z0-9-]*$/) &&
    envRowsValid(envRows) &&
    !manifestBlocked;

  // Storage + env overrides only reach the workload for builtin/custom sources.
  // Helm charts are opaque to the operator and the manifest reconciler applies
  // raw YAML — for those, the overrides would be silently ignored.
  const supportsOverrides =
    tpl?.sourceType === "builtin" || tpl?.sourceType === "custom";

  return (
    <div style={{ maxWidth: 900, margin: "0 auto", display: "flex", flexDirection: "column", gap: 18 }}>
      <PageHeader
        title="Deploy app"
        subtitle="Pick a template from the catalog and give your instance a name."
        actions={
          <Link href="/app-instances" style={{ textDecoration: "none" }}>
            <DhButton>Cancel</DhButton>
          </Link>
        }
      />

      <DhCard padding={18}>
        <SectionHeader
          title="1 · Choose a template"
          eyebrow={selectedTemplate ? "Selected" : "Pick one"}
          dense
          action={
            selectedTemplate && (
              <DhButton size="sm" variant="ghost" onClick={() => setSelectedTemplate(null)}>
                Change
              </DhButton>
            )
          }
        />
        {templates.isLoading ? (
          <div style={{ fontSize: 12.5, color: "var(--fg-subtle)" }}>Loading…</div>
        ) : !templates.data?.length ? (
          <EmptyState
            icon="template"
            title="No templates available"
            body="An admin needs to create a template first."
            action={
              <Link href="/templates/new" style={{ textDecoration: "none" }}>
                <DhButton variant="primary" icon="plus">
                  New template
                </DhButton>
              </Link>
            }
          />
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 12 }}>
            {templates.data
              .filter((t) => t.available !== false)
              .map((t) => {
                const active = selectedTemplate === t.name;
                const blocked =
                  t.sourceType === "manifest" && deployedTemplateRefs.has(t.name);
                return (
                  <button
                    key={t.name}
                    type="button"
                    disabled={blocked}
                    onClick={() => setSelectedTemplate(t.name)}
                    title={
                      blocked
                        ? "This manifest template already has an instance in this environment."
                        : undefined
                    }
                    style={{
                      position: "relative",
                      display: "flex",
                      flexDirection: "column",
                      gap: 7,
                      padding: 14,
                      borderRadius: "var(--r-3)",
                      background: active ? "var(--accent-soft)" : "var(--bg-elev)",
                      border: `1px solid ${active ? "var(--accent)" : "var(--border)"}`,
                      textAlign: "left",
                      cursor: blocked ? "not-allowed" : "pointer",
                      opacity: blocked ? 0.55 : 1,
                      transition: "border-color 120ms ease, background 120ms ease",
                    }}
                  >
                    {active && (
                      <Icon name="checkCircle" size={16} color="var(--accent)" style={{ position: "absolute", top: 12, right: 12 }} />
                    )}
                    <div
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: 8,
                        background: "var(--accent-soft)",
                        color: "var(--accent)",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <Icon name={SOURCE_ICON[t.sourceType] ?? "template"} size={16} />
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      <span style={{ fontSize: 13.5, fontWeight: 600 }}>{t.displayName || t.name}</span>
                      <span style={{ fontSize: 11.5, color: "var(--fg-subtle)", fontFamily: "var(--font-mono)" }}>{t.name}</span>
                    </div>
                    <p
                      style={{
                        margin: 0,
                        fontSize: 12,
                        color: "var(--fg-muted)",
                        lineHeight: 1.5,
                        display: "-webkit-box",
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: "vertical",
                        overflow: "hidden",
                      }}
                    >
                      {t.description || (t.preset && PRESET_SUMMARY[t.preset]) || ""}
                    </p>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                      <Tag size="sm">{t.sourceType}</Tag>
                      {t.preset && <Tag size="sm">{t.preset}</Tag>}
                      {t.needsPassword && <Tag size="sm" icon="key">credentials</Tag>}
                      {blocked && <Tag size="sm" icon="checkCircle">deployed</Tag>}
                    </div>
                  </button>
                );
              })}
          </div>
        )}
      </DhCard>

      {tpl && (
        <DhCard padding={18}>
          <SectionHeader title="2 · Configure" dense />
          {blockingInstance ? (
            <div
              style={{
                fontSize: 12.5,
                color: "var(--fg-muted)",
                padding: "12px 14px",
                background: "var(--bg-sunken)",
                borderRadius: 6,
                borderLeft: "2px solid var(--status-failed)",
                lineHeight: 1.6,
              }}
            >
              <strong style={{ color: "var(--fg)" }}>Already deployed.</strong> A
              manifest template can only run one instance per environment — its
              inline YAML uses fixed resource names.{" "}
              <Link
                href={href.appInstance(blockingInstance.name)}
                style={{ color: "var(--accent)", fontFamily: "var(--font-mono)" }}
              >
                {blockingInstance.name}
              </Link>{" "}
              already uses this template. Delete it first to redeploy.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
              <Field label="Instance name" hint="Lowercase letters, digits, and hyphens.">
                <DhInput
                  value={instanceName}
                  onChange={(v) => setInstanceName(slugify(v))}
                  placeholder={tpl.preset || "my-instance"}
                  mono
                  autoFocus
                />
              </Field>

              {supportsOverrides ? (
                <>
                  <Field label="Storage override" hint="Leave blank to use the template default.">
                    <DhInput value={storageOverride} onChange={setStorageOverride} placeholder="2Gi" mono />
                  </Field>
                  <EnvOverridesEditor rows={envRows} onChange={setEnvRows} collapsible />
                </>
              ) : (
                <span style={{ fontSize: 11.5, color: "var(--fg-subtle)" }}>
                  Helm and manifest instances are configured at the template level —
                  there are no per-instance storage or environment overrides.
                </span>
              )}
            </div>
          )}
        </DhCard>
      )}

      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
        <Link href="/app-instances" style={{ textDecoration: "none" }}>
          <DhButton>Cancel</DhButton>
        </Link>
        <DhButton
          variant="primary"
          icon="server"
          disabled={!canDeploy || createMutation.isPending}
          onClick={() => {
            const overrides = trimEnvRows(envRows);
            createMutation.mutate({
              name: instanceName,
              templateRef: selectedTemplate!,
              storage: storageOverride || undefined,
              envOverrides: overrides.length > 0 ? overrides : undefined,
            });
          }}
        >
          {createMutation.isPending ? "Deploying…" : "Deploy"}
        </DhButton>
      </div>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <label style={{ fontSize: 12.5, fontWeight: 600, color: "var(--fg)" }}>{label}</label>
      {hint && <span style={{ fontSize: 11.5, color: "var(--fg-subtle)" }}>{hint}</span>}
      {children}
    </div>
  );
}
