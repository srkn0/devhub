"use client";

import { Button } from "@devhub/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@devhub/ui/components/card";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Check, Copy, ExternalLink, Loader2, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";
import { trpc } from "@/utils/trpc";

const PHASE_COLORS: Record<string, string> = {
  Ready: "text-green-600",
  Provisioning: "text-yellow-600",
  Failed: "text-destructive",
  Terminating: "text-muted-foreground",
  Unknown: "text-muted-foreground",
};

export default function AppInstancesClient({
  session,
}: {
  session: typeof authClient.$Infer.Session;
}) {
  const activeOrgId = (session.session as any).activeOrganizationId;
  const instances = useQuery(trpc.appInstance.list.queryOptions());

  const deleteMutation = useMutation(
    trpc.appInstance.delete.mutationOptions({
      onSuccess: (_, vars) => {
        instances.refetch();
        toast.success(`Deleted ${vars.name}`);
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  if (!activeOrgId) {
    return (
      <div className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">
        <p className="mb-2">No active environment selected.</p>
        <p className="text-sm">
          Switch to an environment using the selector in the header.
        </p>
      </div>
    );
  }

  if (instances.isLoading) {
    return (
      <div className="flex items-center gap-2 text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">App Instances</h2>
        <Link href="/instances/new">
          <Button>
            <Plus className="mr-2 h-4 w-4" /> Deploy App
          </Button>
        </Link>
      </div>

      {instances.data?.length === 0 && (
        <div className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">
          <p className="mb-2">No apps deployed yet.</p>
          <Link href="/instances/new">
            <Button variant="outline" size="sm">Deploy your first app</Button>
          </Link>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {instances.data?.map((inst) => (
          <Card key={inst.name}>
            <CardHeader className="flex flex-row items-start justify-between pb-2">
              <div>
                <CardTitle className="text-base">{inst.name}</CardTitle>
                <p className="text-xs text-muted-foreground">{inst.templateRef}</p>
              </div>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => deleteMutation.mutate({ name: inst.name })}
              >
                <Trash2 className="h-4 w-4 text-destructive" />
              </Button>
            </CardHeader>
            <CardContent className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`text-sm font-medium ${PHASE_COLORS[inst.phase] ?? PHASE_COLORS.Unknown}`}
                >
                  {inst.phase}
                </span>
                {inst.credentialsSecret && (
                  <CredentialsButton name={inst.name} />
                )}
              </div>
              {inst.connectionURL && (
                <ConnectionRow label="Connect" value={inst.connectionURL} />
              )}
              {inst.url && (
                <ConnectionRow label="Open" value={inst.url} href={inst.url} />
              )}
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}

function ConnectionRow({
  label,
  value,
  href,
}: {
  label: string;
  value: string;
  href?: string;
}) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Copy failed");
    }
  }

  return (
    <div className="flex items-center gap-1 text-xs">
      <span className="shrink-0 text-muted-foreground">{label}:</span>
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="flex-1 truncate font-mono text-primary underline"
          title={value}
        >
          {value}
        </a>
      ) : (
        <code className="flex-1 truncate font-mono" title={value}>
          {value}
        </code>
      )}
      <button
        type="button"
        onClick={copy}
        aria-label="Copy"
        className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        {copied ? <Check className="h-3 w-3 text-green-600" /> : <Copy className="h-3 w-3" />}
      </button>
    </div>
  );
}

function CredentialsButton({ name }: { name: string }) {
  const [show, setShow] = useState(false);
  const creds = useQuery({
    ...trpc.appInstance.getCredentials.queryOptions({ name }),
    enabled: show,
  });

  return (
    <div>
      <Button variant="outline" size="sm" onClick={() => setShow((s) => !s)}>
        <ExternalLink className="mr-1 h-3 w-3" />
        {show ? "Hide" : "Credentials"}
      </Button>
      {show && creds.data && (
        <pre className="mt-2 max-h-40 overflow-auto rounded bg-muted p-2 text-xs">
          {Object.entries(creds.data)
            .map(([k, v]) => `${k}=${v}`)
            .join("\n")}
        </pre>
      )}
    </div>
  );
}
