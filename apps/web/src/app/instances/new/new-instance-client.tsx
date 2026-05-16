"use client";

import { Button } from "@devhub/ui/components/button";
import { Card, CardContent } from "@devhub/ui/components/card";
import { Input } from "@devhub/ui/components/input";
import { Label } from "@devhub/ui/components/label";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CheckCircle2, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { trpc } from "@/utils/trpc";

export default function NewInstanceClient() {
  const router = useRouter();
  const [selectedTemplate, setSelectedTemplate] = useState<string | null>(null);
  const [instanceName, setInstanceName] = useState("");

  const templates = useQuery(trpc.appTemplate.list.queryOptions());

  const createMutation = useMutation(
    trpc.appInstance.create.mutationOptions({
      onSuccess: () => {
        toast.success(`Deploying ${instanceName}…`);
        router.push("/app-instances");
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  if (templates.isLoading) {
    return (
      <div className="flex items-center gap-2 text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading templates…
      </div>
    );
  }

  if (!templates.data?.length) {
    return (
      <p className="text-muted-foreground">
        No templates available. Ask an admin to create some.
      </p>
    );
  }

  return (
    <div className="max-w-2xl space-y-6">
      <section>
        <h2 className="mb-3 text-sm font-medium uppercase tracking-wide text-muted-foreground">
          1. Choose a template
        </h2>
        <div className="grid gap-2 sm:grid-cols-2">
          {templates.data.map((t) => (
            <button
              key={t.name}
              type="button"
              onClick={() => {
                setSelectedTemplate(t.name);
                if (!instanceName) setInstanceName(t.name);
              }}
              className={`relative rounded-lg border p-4 text-left transition-colors hover:border-primary ${
                selectedTemplate === t.name
                  ? "border-primary bg-primary/5"
                  : "border-border"
              }`}
            >
              {selectedTemplate === t.name && (
                <CheckCircle2 className="absolute right-3 top-3 h-4 w-4 text-primary" />
              )}
              <p className="font-medium">{t.displayName}</p>
              <p className="text-xs text-muted-foreground">{t.preset}</p>
            </button>
          ))}
        </div>
      </section>

      {selectedTemplate && (
        <section>
          <h2 className="mb-3 text-sm font-medium uppercase tracking-wide text-muted-foreground">
            2. Name your instance
          </h2>
          <Card>
            <CardContent className="space-y-3 pt-4">
              <div>
                <Label>Instance name</Label>
                <Input
                  value={instanceName}
                  onChange={(e) => setInstanceName(e.target.value)}
                  placeholder="my-db"
                  className="mt-1"
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  Lowercase letters, numbers, and hyphens only.
                </p>
              </div>
              <Button
                disabled={!instanceName || createMutation.isPending}
                onClick={() =>
                  createMutation.mutate({
                    name: instanceName,
                    templateRef: selectedTemplate,
                  })
                }
              >
                {createMutation.isPending && (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                )}
                Deploy
              </Button>
            </CardContent>
          </Card>
        </section>
      )}
    </div>
  );
}
