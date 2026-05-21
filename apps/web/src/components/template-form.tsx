"use client";

import type { RouterInputs, RouterOutputs } from "@devhub/api/routers/index";
import { DhButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { DhInput } from "@devhub/ui/components/dh-input";
import { DhTabs } from "@devhub/ui/components/dh-tabs";
import { Icon } from "@devhub/ui/components/icon";
import { useState } from "react";

import { slugify } from "@/lib/slug";

export type SourceType = "custom" | "helm" | "manifest";
type CreateInput = RouterInputs["appTemplate"]["create"];

const SOURCE_LABEL: Record<SourceType, string> = {
  custom: "Custom image",
  helm: "Helm chart",
  manifest: "Raw manifest",
};

const SOURCE_ICON: Record<SourceType, string> = {
  custom: "server",
  helm: "globe",
  manifest: "code",
};

export interface TemplateFormInitial {
  name: string;
  displayName: string;
  description: string;
  sourceType: SourceType;
  image: string;
  portsStr: string;
  envStr: string;
  storage: string;
  cpu: string;
  memory: string;
  helmRepo: string;
  helmChart: string;
  helmVersion: string;
  helmValues: string;
  manifestInline: string;
  exposeEnabled: boolean;
  exposePort: string;
  exposePath: string;
  exposeBackend: string;
}

/**
 * Converts an `appTemplate.get` payload into the form's string-based state.
 * Built-in templates never reach this — the edit page blocks them — so the
 * source is always one of custom / helm / manifest.
 */
export function templateToFormInitial(
  t: RouterOutputs["appTemplate"]["get"],
): TemplateFormInitial {
  const c = t.custom;
  const h = t.helm;
  return {
    name: t.name,
    displayName: t.displayName,
    description: t.description ?? "",
    sourceType: (t.sourceType as SourceType) ?? "custom",
    image: c?.image ?? "",
    portsStr: (c?.ports ?? []).map((p) => `${p.name}:${p.port}`).join(","),
    envStr: (c?.env ?? []).map((e) => `${e.name}=${e.value}`).join("\n"),
    storage: c?.storage ?? "",
    cpu: c?.resources?.cpu ?? "",
    memory: c?.resources?.memory ?? "",
    helmRepo: h?.repo ?? "",
    helmChart: h?.chart ?? "",
    helmVersion: h?.version ?? "",
    helmValues: h?.values ?? "",
    manifestInline: t.manifest?.inline ?? "",
    exposeEnabled: !!t.expose,
    exposePort: t.expose?.httpPort != null ? String(t.expose.httpPort) : "",
    exposePath: t.expose?.path ?? "",
    exposeBackend: t.expose?.backendServiceName ?? "",
  };
}

interface TemplateFormProps {
  mode: "create" | "edit";
  initial?: TemplateFormInitial;
  /** Edit mode: the source type is fixed to this value and the tabs are hidden. */
  lockedSourceType?: SourceType;
  /** Edit mode: running-instance count, drives the propagation warning. */
  instanceCount?: number;
  submitting: boolean;
  onSubmit: (input: CreateInput) => void;
  onCancel: () => void;
}

/**
 * The AppTemplate create/edit form. Shared by `/templates/new` and
 * `/templates/[name]/edit`. In edit mode the slug and source type are locked
 * (changing either would re-shape running instances) and a callout warns that
 * saving re-reconciles every instance built from the template.
 */
export function TemplateForm({
  mode,
  initial,
  lockedSourceType,
  instanceCount,
  submitting,
  onSubmit,
  onCancel,
}: TemplateFormProps) {
  const isEdit = mode === "edit";

  // These fields seed from `initial` exactly once, at mount — they are NOT
  // re-synced if `initial` changes afterwards. That is safe only because every
  // caller either renders this form with stable `initial` (the /new page) or
  // gives it a `key` tied to the template identity so a different `initial`
  // forces a full remount (see edit-template-client.tsx). Do not rely on prop
  // updates flowing into this state.
  const [name, setName] = useState(initial?.name ?? "");
  const [displayName, setDisplayName] = useState(initial?.displayName ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [sourceType, setSourceType] = useState<SourceType>(
    lockedSourceType ?? initial?.sourceType ?? "custom",
  );

  const [image, setImage] = useState(initial?.image ?? "");
  const [portsStr, setPortsStr] = useState(initial?.portsStr ?? "");
  const [envStr, setEnvStr] = useState(initial?.envStr ?? "");
  const [storage, setStorage] = useState(initial?.storage ?? "");
  const [cpu, setCpu] = useState(initial?.cpu ?? "");
  const [memory, setMemory] = useState(initial?.memory ?? "");

  const [helmRepo, setHelmRepo] = useState(initial?.helmRepo ?? "");
  const [helmChart, setHelmChart] = useState(initial?.helmChart ?? "");
  const [helmVersion, setHelmVersion] = useState(initial?.helmVersion ?? "");
  const [helmValues, setHelmValues] = useState(initial?.helmValues ?? "");

  const [manifestInline, setManifestInline] = useState(
    initial?.manifestInline ?? "",
  );

  const [exposeEnabled, setExposeEnabled] = useState(
    initial?.exposeEnabled ?? false,
  );
  const [exposePort, setExposePort] = useState(initial?.exposePort ?? "");
  const [exposePath, setExposePath] = useState(initial?.exposePath ?? "");
  const [exposeBackend, setExposeBackend] = useState(initial?.exposeBackend ?? "");

  function buildInput(): CreateInput {
    const common = { name, displayName, description: description || undefined };
    const port = parseInt(exposePort, 10);
    const exposeCustom =
      exposeEnabled && port > 0
        ? { httpPort: port, ...(exposePath ? { path: exposePath } : {}) }
        : undefined;
    const exposeBackended =
      exposeEnabled && port > 0 && exposeBackend
        ? {
            httpPort: port,
            ...(exposePath ? { path: exposePath } : {}),
            backendServiceName: exposeBackend,
          }
        : undefined;

    if (sourceType === "custom") {
      const ports = portsStr
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => {
          const [n, p] = s.split(":");
          return { name: n ?? s, port: parseInt(p ?? "80", 10) };
        });
      const env = envStr
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => {
          const idx = s.indexOf("=");
          if (idx === -1) return { name: s, value: "" };
          return { name: s.slice(0, idx), value: s.slice(idx + 1) };
        });
      return {
        ...common,
        sourceType: "custom" as const,
        image,
        ports: ports.length ? ports : undefined,
        env: env.length ? env : undefined,
        storage: storage || undefined,
        resources:
          cpu || memory
            ? { cpu: cpu || undefined, memory: memory || undefined }
            : undefined,
        expose: exposeCustom,
      };
    }
    if (sourceType === "helm") {
      return {
        ...common,
        sourceType: "helm" as const,
        repo: helmRepo,
        chart: helmChart,
        version: helmVersion || undefined,
        values: helmValues || undefined,
        expose: exposeBackended,
      };
    }
    return {
      ...common,
      sourceType: "manifest" as const,
      inline: manifestInline,
      expose: exposeBackended,
    };
  }

  const exposePortNum = parseInt(exposePort, 10);
  const exposeValid =
    !exposeEnabled ||
    (exposePortNum > 0 &&
      exposePortNum <= 65535 &&
      // backendServiceName is required for helm + manifest (the chart or YAML
      // may create multiple Services; the operator needs to know which one).
      (sourceType === "custom" || !!exposeBackend));

  const canSubmit =
    !!name &&
    !!displayName &&
    exposeValid &&
    (sourceType === "custom"
      ? !!image
      : sourceType === "helm"
        ? !!helmRepo && (helmRepo.startsWith("oci://") || !!helmChart)
        : !!manifestInline);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <DhCard padding={18}>
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <Field
            label="Name (slug)"
            hint={
              isEdit
                ? "The CR name is fixed after creation."
                : "URL-safe, no spaces. Used as the CR name."
            }
          >
            <DhInput
              value={name}
              onChange={(v) => setName(slugify(v))}
              placeholder="my-service"
              mono
              disabled={isEdit}
            />
          </Field>
          <Field label="Display name">
            <DhInput
              value={displayName}
              onChange={setDisplayName}
              placeholder="My Service"
            />
          </Field>
          <Field label="Description" hint="Shown next to the deploy button.">
            <DhInput
              value={description}
              onChange={setDescription}
              placeholder="What is this service for?"
            />
          </Field>
        </div>
      </DhCard>

      <DhCard padding={0}>
        {isEdit ? (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "12px 18px",
              borderBottom: "1px solid var(--border)",
            }}
          >
            <Icon name={SOURCE_ICON[sourceType]} size={14} color="var(--fg-subtle)" />
            <span style={{ fontSize: 13, fontWeight: 600 }}>
              {SOURCE_LABEL[sourceType]}
            </span>
            <span style={{ fontSize: 11.5, color: "var(--fg-subtle)" }}>
              · source type is locked after creation
            </span>
          </div>
        ) : (
          <DhTabs
            value={sourceType}
            onChange={(v) => setSourceType(v as SourceType)}
            tabs={[
              { value: "custom", label: "Custom image", icon: "server" },
              { value: "helm", label: "Helm chart", icon: "globe" },
              { value: "manifest", label: "Raw manifest", icon: "code" },
            ]}
            style={{ padding: "0 18px" }}
          />
        )}
        <div style={{ padding: 18, display: "flex", flexDirection: "column", gap: 14 }}>
          {sourceType === "custom" && (
            <>
              <div
                style={{
                  fontSize: 12,
                  color: "var(--fg-muted)",
                  padding: "10px 12px",
                  background: "var(--bg-sunken)",
                  borderRadius: 6,
                  borderLeft: "2px solid var(--accent)",
                  lineHeight: 1.5,
                }}
              >
                <strong style={{ color: "var(--fg)" }}>What gets deployed:</strong> the
                operator creates one{" "}
                <code style={{ fontFamily: "var(--font-mono)" }}>Deployment</code> (single
                replica, your image, the env vars below) and one{" "}
                <code style={{ fontFamily: "var(--font-mono)" }}>Service</code> exposing the
                ports you list. If <em>Storage</em> is set, a PVC is mounted at{" "}
                <code style={{ fontFamily: "var(--font-mono)" }}>/data</code>. Both are
                scoped to the tenant's namespace and owned by the AppInstance — deleting the
                instance cascade-GCs them.
              </div>
              <Field label="Image *">
                <DhInput value={image} onChange={setImage} placeholder="nginx:1.25" mono />
              </Field>
              <Field label="Ports" hint="name:port, comma-separated.">
                <DhInput
                  value={portsStr}
                  onChange={setPortsStr}
                  placeholder="http:8080,metrics:9090"
                  mono
                />
              </Field>
              <Field label="Env" hint="KEY=VALUE, one per line.">
                <Textarea
                  value={envStr}
                  onChange={setEnvStr}
                  rows={4}
                  placeholder={"MODE=production\nDEBUG=false"}
                />
              </Field>
              <div
                style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 12 }}
              >
                <Field
                  label="Storage"
                  hint={
                    isEdit
                      ? "Affects new instances only — existing PVCs keep their size."
                      : undefined
                  }
                >
                  <DhInput value={storage} onChange={setStorage} placeholder="1Gi" mono />
                </Field>
                <Field label="CPU request">
                  <DhInput value={cpu} onChange={setCpu} placeholder="250m" mono />
                </Field>
                <Field label="Memory request">
                  <DhInput value={memory} onChange={setMemory} placeholder="256Mi" mono />
                </Field>
              </div>
            </>
          )}

          {sourceType === "helm" && (
            <>
              <Field
                label="Helm repo URL *"
                hint="Classic repos (https://…/charts) or OCI (oci://ghcr.io/…). For OCI URLs that already include the chart, leave Chart name blank."
              >
                <DhInput
                  value={helmRepo}
                  onChange={setHelmRepo}
                  placeholder="https://charts.bitnami.com/bitnami"
                  mono
                />
              </Field>
              <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 12 }}>
                <Field
                  label={
                    helmRepo.startsWith("oci://")
                      ? "Chart name (optional for OCI)"
                      : "Chart name *"
                  }
                >
                  <DhInput
                    value={helmChart}
                    onChange={setHelmChart}
                    placeholder="kafka"
                    mono
                  />
                </Field>
                <Field label="Version">
                  <DhInput
                    value={helmVersion}
                    onChange={setHelmVersion}
                    placeholder="26.0.0"
                    mono
                  />
                </Field>
              </div>
              <Field label="Values (YAML)">
                <Textarea
                  value={helmValues}
                  onChange={setHelmValues}
                  rows={6}
                  placeholder={"replicaCount: 1\nservice:\n  type: ClusterIP"}
                />
              </Field>
            </>
          )}

          {sourceType === "manifest" && (
            <Field
              label="Manifest YAML *"
              hint={
                isEdit
                  ? "Multi-document supported. Removing a resource here does not delete it from the cluster — clean up orphans manually."
                  : "Multi-document supported."
              }
            >
              <Textarea
                value={manifestInline}
                onChange={setManifestInline}
                rows={14}
                placeholder={
                  "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: my-app\n..."
                }
              />
            </Field>
          )}
        </div>
      </DhCard>

      <DhCard padding={18}>
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <Checkbox
            checked={exposeEnabled}
            onChange={setExposeEnabled}
            label="Auto-expose via HTTPRoute"
          />
          <span style={{ fontSize: 11.5, color: "var(--fg-subtle)", marginTop: -4 }}>
            Generates a Gateway-attached{" "}
            <code style={{ fontFamily: "var(--font-mono)" }}>HTTPRoute</code> for every
            AppInstance created from this template. Uses the cluster's wildcard hostname
            pattern (
            <code style={{ fontFamily: "var(--font-mono)" }}>
              {"<instance>-<env>.<baseDomain>"}
            </code>
            ). Leave off for TCP-only services that should stay in-cluster.
          </span>
          {exposeEnabled && (
            <>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <Field label="HTTP port *" hint="The Service port to route traffic to.">
                  <DhInput
                    value={exposePort}
                    onChange={setExposePort}
                    placeholder="8080"
                    mono
                  />
                </Field>
                <Field label="Path" hint="Optional URL path prefix (default /).">
                  <DhInput
                    value={exposePath}
                    onChange={setExposePath}
                    placeholder="/"
                    mono
                  />
                </Field>
              </div>
              {sourceType !== "custom" && (
                <Field
                  label="Backend Service name *"
                  hint={
                    sourceType === "helm"
                      ? "Name of the Service the chart creates (e.g. release fullname). Required because Helm charts may render several Services."
                      : "Name of the Service in your YAML to route to. Required because the raw manifest may declare several Services."
                  }
                >
                  <DhInput
                    value={exposeBackend}
                    onChange={setExposeBackend}
                    placeholder={sourceType === "helm" ? "my-release-kafka" : "my-app"}
                    mono
                  />
                </Field>
              )}
            </>
          )}
        </div>
      </DhCard>

      {isEdit && (
        <div
          style={{
            fontSize: 12,
            color: "var(--fg-muted)",
            padding: "10px 12px",
            background: "var(--bg-sunken)",
            borderRadius: 6,
            borderLeft: "2px solid var(--accent)",
            lineHeight: 1.5,
          }}
        >
          {instanceCount && instanceCount > 0 ? (
            <>
              <strong style={{ color: "var(--fg)" }}>Heads up:</strong> saving updates the
              spec for {instanceCount} running instance
              {instanceCount === 1 ? "" : "s"} of this template. The operator re-reconciles
              each one — pods may restart and Helm releases are upgraded.
            </>
          ) : (
            "No instances currently use this template, so saving only affects future deployments."
          )}
        </div>
      )}

      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
        <DhButton onClick={onCancel}>Cancel</DhButton>
        <DhButton
          variant="primary"
          icon={isEdit ? "check" : "plus"}
          disabled={!canSubmit || submitting}
          onClick={() => onSubmit(buildInput())}
        >
          {submitting
            ? isEdit
              ? "Saving…"
              : "Creating…"
            : isEdit
              ? "Save changes"
              : "Create template"}
        </DhButton>
      </div>
    </div>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <label style={{ fontSize: 12.5, fontWeight: 600, color: "var(--fg)" }}>{label}</label>
      {hint && <span style={{ fontSize: 11.5, color: "var(--fg-subtle)" }}>{hint}</span>}
      {children}
    </div>
  );
}

function Textarea({
  value,
  onChange,
  rows,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  rows: number;
  placeholder?: string;
}) {
  return (
    <textarea
      value={value}
      onChange={(e) => onChange(e.target.value)}
      rows={rows}
      placeholder={placeholder}
      style={{
        width: "100%",
        padding: 10,
        border: "1px solid var(--border)",
        borderRadius: 6,
        background: "var(--bg-elev)",
        color: "var(--fg)",
        fontFamily: "var(--font-mono)",
        fontSize: 12,
        resize: "vertical",
        outline: "none",
      }}
    />
  );
}

function Checkbox({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <label
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 8,
        fontSize: 13,
        color: "var(--fg)",
        cursor: "pointer",
      }}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>{label}</span>
    </label>
  );
}
