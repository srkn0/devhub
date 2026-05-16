"use client";

import { Code } from "@devhub/ui/components/dh-atoms";
import { DhButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { DhInput } from "@devhub/ui/components/dh-input";
import { DhTabs } from "@devhub/ui/components/dh-tabs";
import { PageHeader } from "@devhub/ui/components/page-header";
import { useMutation } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { href } from "@/lib/href";
import { slugify } from "@/lib/slug";
import { trpc } from "@/utils/trpc";

type SourceType = "builtin" | "fields" | "helm" | "manifest";

const PRESETS = ["postgres", "redis", "mongodb", "mysql", "nats", "rabbitmq", "elasticsearch", "minio"] as const;

const PRESET_NEEDS_PASSWORD: Record<string, boolean> = {
  postgres: true, mysql: true, mongodb: true, redis: false,
  nats: false, rabbitmq: true, elasticsearch: false, minio: true,
};

export default function NewTemplateClient() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [description, setDescription] = useState("");
  const [needsPassword, setNeedsPassword] = useState(false);
  const [sourceType, setSourceType] = useState<SourceType>("builtin");

  const [preset, setPreset] = useState<typeof PRESETS[number]>("postgres");

  const [image, setImage] = useState("");
  const [portsStr, setPortsStr] = useState("");
  const [envStr, setEnvStr] = useState("");
  const [storage, setStorage] = useState("");
  const [cpu, setCpu] = useState("");
  const [memory, setMemory] = useState("");

  const [helmRepo, setHelmRepo] = useState("");
  const [helmChart, setHelmChart] = useState("");
  const [helmVersion, setHelmVersion] = useState("");
  const [helmValues, setHelmValues] = useState("");

  const [manifestInline, setManifestInline] = useState("");

  const createMutation = useMutation(
    trpc.appTemplate.create.mutationOptions({
      onSuccess: (r) => {
        toast.success(`Template ${r.name} created`);
        router.push(href.template(r.name));
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  function buildInput() {
    const common = { name, displayName, description: description || undefined, needsPassword };
    if (sourceType === "builtin") {
      return {
        ...common,
        sourceType: "builtin" as const,
        preset,
        needsPassword: needsPassword || (PRESET_NEEDS_PASSWORD[preset] ?? false),
      };
    }
    if (sourceType === "fields") {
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
          return { name: s.slice(0, idx), value: s.slice(idx + 1) };
        });
      return {
        ...common,
        sourceType: "fields" as const,
        image,
        ports: ports.length ? ports : undefined,
        env: env.length ? env : undefined,
        storage: storage || undefined,
        resources: cpu || memory ? { cpu: cpu || undefined, memory: memory || undefined } : undefined,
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
      };
    }
    return { ...common, sourceType: "manifest" as const, inline: manifestInline };
  }

  const canSubmit =
    !!name &&
    !!displayName &&
    (sourceType === "builtin"
      ? !!preset
      : sourceType === "fields"
        ? !!image
        : sourceType === "helm"
          ? !!(helmRepo && helmChart)
          : !!manifestInline);

  return (
    <div style={{ maxWidth: 780, margin: "0 auto", display: "flex", flexDirection: "column", gap: 18 }}>
      <PageHeader
        title="New template"
        subtitle="Curated services any developer can deploy. Choose a source type below."
        actions={
          <Link href="/templates" style={{ textDecoration: "none" }}>
            <DhButton>Cancel</DhButton>
          </Link>
        }
      />

      <DhCard padding={18}>
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <Field label="Name (slug)" hint="URL-safe, no spaces. Used as the CR name.">
            <DhInput value={name} onChange={(v) => setName(slugify(v))} placeholder="my-service" mono />
          </Field>
          <Field label="Display name">
            <DhInput value={displayName} onChange={setDisplayName} placeholder="My Service" />
          </Field>
          <Field label="Description" hint="Shown next to the deploy button.">
            <DhInput value={description} onChange={setDescription} placeholder="What is this service for?" />
          </Field>
        </div>
      </DhCard>

      <DhCard padding={0}>
        <DhTabs
          value={sourceType}
          onChange={(v) => setSourceType(v as SourceType)}
          tabs={[
            { value: "builtin", label: "Builtin preset", icon: "cube" },
            { value: "fields", label: "Custom image", icon: "server" },
            { value: "helm", label: "Helm chart", icon: "globe" },
            { value: "manifest", label: "Raw manifest", icon: "code" },
          ]}
          style={{ padding: "0 18px" }}
        />
        <div style={{ padding: 18, display: "flex", flexDirection: "column", gap: 14 }}>
          {sourceType === "builtin" && (
            <>
              <Field label="Preset">
                <select
                  value={preset}
                  onChange={(e) => setPreset(e.target.value as typeof PRESETS[number])}
                  style={{
                    height: 36,
                    padding: "0 11px",
                    fontSize: 13,
                    background: "var(--bg-elev)",
                    border: "1px solid var(--border)",
                    borderRadius: "var(--r-2)",
                    color: "var(--fg)",
                    fontFamily: "var(--font-mono)",
                  }}
                >
                  {PRESETS.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="" hint="">
                <Checkbox checked={needsPassword} onChange={setNeedsPassword} label="Needs password (auto-generate credentials secret)" />
              </Field>
            </>
          )}

          {sourceType === "fields" && (
            <>
              <Field label="Image *">
                <DhInput value={image} onChange={setImage} placeholder="nginx:1.25" mono />
              </Field>
              <Field label="Ports" hint="name:port, comma-separated.">
                <DhInput value={portsStr} onChange={setPortsStr} placeholder="http:8080,metrics:9090" mono />
              </Field>
              <Field label="Env" hint="KEY=VALUE, one per line.">
                <Textarea value={envStr} onChange={setEnvStr} rows={4} placeholder={"MODE=production\nDEBUG=false"} />
              </Field>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 12 }}>
                <Field label="Storage">
                  <DhInput value={storage} onChange={setStorage} placeholder="1Gi" mono />
                </Field>
                <Field label="CPU request">
                  <DhInput value={cpu} onChange={setCpu} placeholder="250m" mono />
                </Field>
                <Field label="Memory request">
                  <DhInput value={memory} onChange={setMemory} placeholder="256Mi" mono />
                </Field>
              </div>
              <Checkbox checked={needsPassword} onChange={setNeedsPassword} label="Auto-generate credentials secret" />
            </>
          )}

          {sourceType === "helm" && (
            <>
              <Field label="Helm repo URL *">
                <DhInput value={helmRepo} onChange={setHelmRepo} placeholder="https://charts.bitnami.com/bitnami" mono />
              </Field>
              <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 12 }}>
                <Field label="Chart name *">
                  <DhInput value={helmChart} onChange={setHelmChart} placeholder="kafka" mono />
                </Field>
                <Field label="Version">
                  <DhInput value={helmVersion} onChange={setHelmVersion} placeholder="26.0.0" mono />
                </Field>
              </div>
              <Field label="Values (YAML)">
                <Textarea value={helmValues} onChange={setHelmValues} rows={6} placeholder={"replicaCount: 1\nservice:\n  type: ClusterIP"} />
              </Field>
            </>
          )}

          {sourceType === "manifest" && (
            <Field label="Manifest YAML *" hint="Multi-document supported.">
              <Textarea
                value={manifestInline}
                onChange={setManifestInline}
                rows={14}
                placeholder={"apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: my-app\n..."}
              />
            </Field>
          )}
        </div>
      </DhCard>

      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
        <Link href="/templates" style={{ textDecoration: "none" }}>
          <DhButton>Cancel</DhButton>
        </Link>
        <DhButton
          variant="primary"
          icon="plus"
          disabled={!canSubmit || createMutation.isPending}
          onClick={() => createMutation.mutate(buildInput() as never)}
        >
          {createMutation.isPending ? "Creating…" : "Create template"}
        </DhButton>
      </div>

      <p style={{ fontSize: 11.5, color: "var(--fg-subtle)", margin: 0 }}>
        Tip: a template's spec is immutable for most fields — edit lands next milestone. For now, you can delete + recreate.
      </p>

      {/* Suppress unused */}
      <div style={{ display: "none" }}>
        <Code>{""}</Code>
      </div>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {label && <label style={{ fontSize: 12.5, fontWeight: 600, color: "var(--fg)" }}>{label}</label>}
      {hint && <span style={{ fontSize: 11.5, color: "var(--fg-subtle)" }}>{hint}</span>}
      {children}
    </div>
  );
}

function Textarea({ value, onChange, rows, placeholder }: { value: string; onChange: (v: string) => void; rows: number; placeholder?: string }) {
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

function Checkbox({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, color: "var(--fg)", cursor: "pointer" }}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}
