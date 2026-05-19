"use client";

import { Code, EmptyState, SectionHeader, Tag } from "@devhub/ui/components/dh-atoms";
import { DhButton, DhIconButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { DhInput } from "@devhub/ui/components/dh-input";
import { Icon } from "@devhub/ui/components/icon";
import { PageHeader } from "@devhub/ui/components/page-header";
import { useMutation, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { href } from "@/lib/href";
import { slugify } from "@/lib/slug";
import { trpc } from "@/utils/trpc";

type EnvRow = { name: string; value: string };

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

  const [selectedTemplate, setSelectedTemplate] = useState<string | null>(initialTemplate);
  const [instanceName, setInstanceName] = useState("");
  const [storageOverride, setStorageOverride] = useState("");
  const [envRows, setEnvRows] = useState<EnvRow[]>([]);
  const [envExpanded, setEnvExpanded] = useState(false);

  useEffect(() => {
    if (initialTemplate && !instanceName) setInstanceName(initialTemplate);
  }, [initialTemplate, instanceName]);

  const tpl = useMemo(
    () => templates.data?.find((t) => t.name === selectedTemplate) ?? null,
    [templates.data, selectedTemplate],
  );

  const createMutation = useMutation(
    trpc.appInstance.create.mutationOptions({
      onSuccess: (r) => {
        toast.success(`Deploying ${r.name}…`);
        router.push(href.appInstance(r.name));
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const trimmedEnvRows = useMemo(
    () => envRows.filter((r) => r.name.trim() !== ""),
    [envRows],
  );
  const envNameValid = trimmedEnvRows.every((r) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(r.name));
  const canDeploy =
    !!selectedTemplate && !!instanceName.match(/^[a-z0-9][a-z0-9-]*$/) && envNameValid;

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
                return (
                  <button
                    key={t.name}
                    type="button"
                    onClick={() => setSelectedTemplate(t.name)}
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
                      cursor: "pointer",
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
            <Field label="Storage override" hint="Leave blank to use the template default.">
              <DhInput value={storageOverride} onChange={setStorageOverride} placeholder="2Gi" mono />
            </Field>

            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <button
                type="button"
                onClick={() => setEnvExpanded((v) => !v)}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  background: "transparent",
                  border: "none",
                  padding: 0,
                  cursor: "pointer",
                  fontSize: 12.5,
                  fontWeight: 600,
                  color: "var(--fg)",
                }}
              >
                <Icon name={envExpanded ? "chevronDown" : "chevronRight"} size={14} color="var(--fg-subtle)" />
                Environment overrides
                {trimmedEnvRows.length > 0 && (
                  <Tag size="sm">{trimmedEnvRows.length}</Tag>
                )}
              </button>
              {envExpanded && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <span style={{ fontSize: 11.5, color: "var(--fg-subtle)" }}>
                    Names matching the template's vars replace the value; new names are appended.
                    Useful for tweaking <Code>POSTGRES_DB</Code>, <Code>MINIO_ROOT_USER</Code>, or adding custom config.
                  </span>
                  {envRows.length === 0 ? (
                    <div style={{ fontSize: 12, color: "var(--fg-subtle)" }}>No overrides yet.</div>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {envRows.map((row, idx) => {
                        const nameInvalid =
                          row.name.trim() !== "" && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(row.name);
                        return (
                          <div
                            key={idx}
                            style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 6 }}
                          >
                            <DhInput
                              value={row.name}
                              onChange={(v) =>
                                setEnvRows((rows) =>
                                  rows.map((r, i) => (i === idx ? { ...r, name: v } : r)),
                                )
                              }
                              placeholder="NAME"
                              mono
                              error={nameInvalid || undefined}
                            />
                            <DhInput
                              value={row.value}
                              onChange={(v) =>
                                setEnvRows((rows) =>
                                  rows.map((r, i) => (i === idx ? { ...r, value: v } : r)),
                                )
                              }
                              placeholder="value"
                              mono
                            />
                            <DhIconButton
                              name="trash"
                              title="Remove"
                              onClick={() =>
                                setEnvRows((rows) => rows.filter((_, i) => i !== idx))
                              }
                            />
                          </div>
                        );
                      })}
                    </div>
                  )}
                  <div>
                    <DhButton
                      size="sm"
                      icon="plus"
                      onClick={() => setEnvRows((rows) => [...rows, { name: "", value: "" }])}
                    >
                      Add variable
                    </DhButton>
                  </div>
                </div>
              )}
            </div>
          </div>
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
          onClick={() =>
            createMutation.mutate({
              name: instanceName,
              templateRef: selectedTemplate!,
              storage: storageOverride || undefined,
              envOverrides: trimmedEnvRows.length > 0 ? trimmedEnvRows : undefined,
            })
          }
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
