"use client";

import { Button } from "@devhub/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@devhub/ui/components/card";
import { Input } from "@devhub/ui/components/input";
import { Label } from "@devhub/ui/components/label";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { trpc } from "@/utils/trpc";

type SourceType = "builtin" | "fields" | "helm" | "manifest";

const PRESETS = [
  "postgres", "redis", "mongodb", "mysql",
  "nats", "rabbitmq", "elasticsearch", "minio",
] as const;

const PRESET_NEEDS_PASSWORD: Record<string, boolean> = {
  postgres: true, mysql: true, mongodb: true, redis: false,
  nats: false, rabbitmq: true, elasticsearch: false, minio: true,
};

const SOURCE_TYPE_LABELS: Record<SourceType, string> = {
  builtin: "Builtin Preset",
  fields: "Custom Image",
  helm: "Helm Chart",
  manifest: "Raw Manifest",
};

function SourceTypeTabs({
  value,
  onChange,
}: {
  value: SourceType;
  onChange: (v: SourceType) => void;
}) {
  return (
    <div className="flex gap-1 rounded-md border p-1">
      {(["builtin", "fields", "helm", "manifest"] as SourceType[]).map((t) => (
        <button
          key={t}
          type="button"
          onClick={() => onChange(t)}
          className={`flex-1 rounded px-2 py-1 text-xs font-medium transition-colors ${
            value === t
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:bg-muted"
          }`}
        >
          {SOURCE_TYPE_LABELS[t]}
        </button>
      ))}
    </div>
  );
}

export default function TemplatesClient() {
  const [showCreate, setShowCreate] = useState(false);

  const [name, setName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [description, setDescription] = useState("");
  const [sourceType, setSourceType] = useState<SourceType>("builtin");
  const [needsPassword, setNeedsPassword] = useState(false);

  const [preset, setPreset] = useState("postgres");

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

  const templates = useQuery(trpc.appTemplate.list.queryOptions());

  function resetForm() {
    setName(""); setDisplayName(""); setDescription(""); setSourceType("builtin");
    setNeedsPassword(false); setPreset("postgres");
    setImage(""); setPortsStr(""); setEnvStr(""); setStorage(""); setCpu(""); setMemory("");
    setHelmRepo(""); setHelmChart(""); setHelmVersion(""); setHelmValues("");
    setManifestInline("");
    setShowCreate(false);
  }

  function buildInput() {
    const common = { name, displayName, description: description || undefined, needsPassword };
    if (sourceType === "builtin") {
      return { ...common, sourceType: "builtin" as const, preset: preset as typeof PRESETS[number],
        needsPassword: needsPassword || (PRESET_NEEDS_PASSWORD[preset] ?? false) };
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
        ...common, sourceType: "fields" as const, image,
        ports: ports.length ? ports : undefined,
        env: env.length ? env : undefined,
        storage: storage || undefined,
        resources: (cpu || memory) ? { cpu: cpu || undefined, memory: memory || undefined } : undefined,
      };
    }
    if (sourceType === "helm") {
      return { ...common, sourceType: "helm" as const, repo: helmRepo, chart: helmChart,
        version: helmVersion || undefined, values: helmValues || undefined };
    }
    return { ...common, sourceType: "manifest" as const, inline: manifestInline };
  }

  const createMutation = useMutation(
    trpc.appTemplate.create.mutationOptions({
      onSuccess: () => { templates.refetch(); resetForm(); toast.success("Template created"); },
      onError: (err) => toast.error(err.message),
    }),
  );

  const deleteMutation = useMutation(
    trpc.appTemplate.delete.mutationOptions({
      onSuccess: () => { templates.refetch(); toast.success("Template deleted"); },
      onError: (err) => toast.error(err.message),
    }),
  );

  const canSubmit =
    name && displayName &&
    (sourceType === "builtin" ? !!preset :
     sourceType === "fields" ? !!image :
     sourceType === "helm" ? !!(helmRepo && helmChart) :
     !!manifestInline);

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button onClick={() => setShowCreate(true)}>
          <Plus className="mr-2 h-4 w-4" /> New Template
        </Button>
      </div>

      {showCreate && (
        <Card>
          <CardHeader>
            <CardTitle>Create App Template</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Name (slug)</Label>
                <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="my-service" />
              </div>
              <div>
                <Label>Display Name</Label>
                <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="My Service" />
              </div>
            </div>
            <div>
              <Label>Description</Label>
              <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Optional" />
            </div>

            <div>
              <Label className="mb-1 block">Source Type</Label>
              <SourceTypeTabs value={sourceType} onChange={setSourceType} />
            </div>

            {sourceType === "builtin" && (
              <div>
                <Label>Preset</Label>
                <select
                  className="mt-1 w-full rounded-md border bg-background px-3 py-2 text-sm"
                  value={preset}
                  onChange={(e) => setPreset(e.target.value)}
                >
                  {PRESETS.map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
              </div>
            )}

            {sourceType === "fields" && (
              <div className="space-y-3">
                <div>
                  <Label>Image *</Label>
                  <Input value={image} onChange={(e) => setImage(e.target.value)} placeholder="nginx:1.25" />
                </div>
                <div>
                  <Label>Ports <span className="text-muted-foreground text-xs">(name:port, comma-separated)</span></Label>
                  <Input value={portsStr} onChange={(e) => setPortsStr(e.target.value)} placeholder="http:8080,metrics:9090" />
                </div>
                <div>
                  <Label>Environment Variables <span className="text-muted-foreground text-xs">(KEY=VALUE, one per line)</span></Label>
                  <textarea
                    className="mt-1 w-full rounded-md border bg-background px-3 py-2 font-mono text-sm"
                    rows={3}
                    value={envStr}
                    onChange={(e) => setEnvStr(e.target.value)}
                    placeholder={"MODE=production\nDEBUG=false"}
                  />
                </div>
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <Label>Storage</Label>
                    <Input value={storage} onChange={(e) => setStorage(e.target.value)} placeholder="1Gi" />
                  </div>
                  <div>
                    <Label>CPU Request</Label>
                    <Input value={cpu} onChange={(e) => setCpu(e.target.value)} placeholder="250m" />
                  </div>
                  <div>
                    <Label>Memory Request</Label>
                    <Input value={memory} onChange={(e) => setMemory(e.target.value)} placeholder="256Mi" />
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="needsPassword"
                    checked={needsPassword}
                    onChange={(e) => setNeedsPassword(e.target.checked)}
                  />
                  <Label htmlFor="needsPassword">Needs password (auto-generate credentials secret)</Label>
                </div>
              </div>
            )}

            {sourceType === "helm" && (
              <div className="space-y-3">
                <div>
                  <Label>Helm Repo URL *</Label>
                  <Input value={helmRepo} onChange={(e) => setHelmRepo(e.target.value)} placeholder="https://charts.bitnami.com/bitnami" />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label>Chart Name *</Label>
                    <Input value={helmChart} onChange={(e) => setHelmChart(e.target.value)} placeholder="kafka" />
                  </div>
                  <div>
                    <Label>Version</Label>
                    <Input value={helmVersion} onChange={(e) => setHelmVersion(e.target.value)} placeholder="26.0.0" />
                  </div>
                </div>
                <div>
                  <Label>Values <span className="text-muted-foreground text-xs">(YAML)</span></Label>
                  <textarea
                    className="mt-1 w-full rounded-md border bg-background px-3 py-2 font-mono text-sm"
                    rows={5}
                    value={helmValues}
                    onChange={(e) => setHelmValues(e.target.value)}
                    placeholder={"replicaCount: 1\nservice:\n  type: ClusterIP"}
                  />
                </div>
              </div>
            )}

            {sourceType === "manifest" && (
              <div>
                <Label>Manifest YAML * <span className="text-muted-foreground text-xs">(multi-document supported)</span></Label>
                <textarea
                  className="mt-1 w-full rounded-md border bg-background px-3 py-2 font-mono text-sm"
                  rows={10}
                  value={manifestInline}
                  onChange={(e) => setManifestInline(e.target.value)}
                  placeholder={"apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: my-app\nspec:\n  ..."}
                />
              </div>
            )}

            <div className="flex gap-2 pt-2">
              <Button
                disabled={!canSubmit || createMutation.isPending}
                onClick={() => createMutation.mutate(buildInput() as any)}
              >
                {createMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Create
              </Button>
              <Button variant="outline" onClick={resetForm}>Cancel</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {templates.isLoading && (
        <div className="flex items-center gap-2 text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading templates…
        </div>
      )}

      {templates.data?.length === 0 && (
        <p className="text-sm text-muted-foreground">No templates yet. Create one above.</p>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {templates.data?.map((t) => (
          <Card key={t.name}>
            <CardHeader className="flex flex-row items-start justify-between pb-2">
              <div>
                <CardTitle className="text-base">{t.displayName}</CardTitle>
                <p className="text-xs text-muted-foreground">{t.name}</p>
              </div>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => deleteMutation.mutate({ name: t.name })}
              >
                <Trash2 className="h-4 w-4 text-destructive" />
              </Button>
            </CardHeader>
            <CardContent>
              <p className="mb-2 text-sm text-muted-foreground">{t.description}</p>
              <div className="flex flex-wrap gap-1">
                <span className="rounded bg-muted px-2 py-0.5 text-xs">{t.sourceType}</span>
                {t.preset && <span className="rounded bg-muted px-2 py-0.5 text-xs">{t.preset}</span>}
                {t.image && <span className="rounded bg-muted px-2 py-0.5 text-xs font-mono">{t.image}</span>}
                {t.chart && <span className="rounded bg-muted px-2 py-0.5 text-xs">{t.chart}</span>}
                {t.needsPassword && (
                  <span className="rounded bg-muted px-2 py-0.5 text-xs">credentials</span>
                )}
                {!t.available && (
                  <span className="rounded bg-destructive/10 px-2 py-0.5 text-xs text-destructive">unavailable</span>
                )}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
