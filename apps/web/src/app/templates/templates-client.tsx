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

const PRESETS = [
  "postgres",
  "redis",
  "mongodb",
  "mysql",
  "nats",
  "rabbitmq",
  "elasticsearch",
  "minio",
] as const;

type Preset = (typeof PRESETS)[number];

const PRESET_DEFAULTS: Record<Preset, { needsPassword: boolean }> = {
  postgres: { needsPassword: true },
  mysql: { needsPassword: true },
  mongodb: { needsPassword: true },
  redis: { needsPassword: false },
  nats: { needsPassword: false },
  rabbitmq: { needsPassword: true },
  elasticsearch: { needsPassword: false },
  minio: { needsPassword: true },
};

export default function TemplatesClient() {
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [description, setDescription] = useState("");
  const [preset, setPreset] = useState<Preset>("postgres");

  const templates = useQuery(trpc.appTemplate.list.queryOptions());

  const createMutation = useMutation(
    trpc.appTemplate.create.mutationOptions({
      onSuccess: () => {
        templates.refetch();
        setShowCreate(false);
        setName("");
        setDisplayName("");
        setDescription("");
        setPreset("postgres");
        toast.success("Template created");
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const deleteMutation = useMutation(
    trpc.appTemplate.delete.mutationOptions({
      onSuccess: () => {
        templates.refetch();
        toast.success("Template deleted");
      },
      onError: (err) => toast.error(err.message),
    }),
  );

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
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Name (slug)</Label>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="postgres-16"
                />
              </div>
              <div>
                <Label>Display Name</Label>
                <Input
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="PostgreSQL 16"
                />
              </div>
            </div>
            <div>
              <Label>Description</Label>
              <Input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Optional description"
              />
            </div>
            <div>
              <Label>Preset</Label>
              <select
                className="mt-1 w-full rounded-md border bg-background px-3 py-2 text-sm"
                value={preset}
                onChange={(e) => setPreset(e.target.value as Preset)}
              >
                {PRESETS.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex gap-2 pt-2">
              <Button
                disabled={!name || !displayName || createMutation.isPending}
                onClick={() =>
                  createMutation.mutate({
                    name,
                    displayName,
                    description: description || undefined,
                    preset,
                    needsPassword: PRESET_DEFAULTS[preset].needsPassword,
                  })
                }
              >
                {createMutation.isPending && (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                )}
                Create
              </Button>
              <Button variant="outline" onClick={() => setShowCreate(false)}>
                Cancel
              </Button>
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
        <p className="text-sm text-muted-foreground">
          No templates yet. Create one above.
        </p>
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
                <span className="rounded bg-muted px-2 py-0.5 text-xs">{t.preset}</span>
                {t.needsPassword && (
                  <span className="rounded bg-muted px-2 py-0.5 text-xs">credentials</span>
                )}
                {!t.available && (
                  <span className="rounded bg-destructive/10 px-2 py-0.5 text-xs text-destructive">
                    unavailable
                  </span>
                )}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
