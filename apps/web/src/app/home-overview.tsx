"use client";

import { Card, CardContent, CardHeader, CardTitle } from "@devhub/ui/components/card";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import Link from "next/link";

import { authClient } from "@/lib/auth-client";
import { trpc } from "@/utils/trpc";

const PHASE_TEXT_COLORS: Record<string, string> = {
  Ready: "text-green-600",
  Provisioning: "text-yellow-600",
  Failed: "text-destructive",
  Terminating: "text-muted-foreground",
  Unknown: "text-muted-foreground",
};

const PHASE_BADGE_COLORS: Record<string, string> = {
  Ready: "bg-green-100 text-green-800",
  Provisioning: "bg-yellow-100 text-yellow-800",
  Failed: "bg-red-100 text-red-800",
};

function PhaseBadge({ phase }: { phase: string }) {
  return (
    <span
      className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${
        PHASE_BADGE_COLORS[phase] ?? "bg-gray-100 text-gray-800"
      }`}
    >
      {phase}
    </span>
  );
}

export default function HomeOverview({
  session,
}: {
  session: typeof authClient.$Infer.Session;
}) {
  const activeOrgId = (session.session as any).activeOrganizationId;
  const envs = useQuery(trpc.environment.list.queryOptions());
  const instances = useQuery({
    ...trpc.appInstance.list.queryOptions(),
    enabled: !!activeOrgId,
  });
  const workspaces = useQuery({
    ...trpc.workspace.list.queryOptions(),
    enabled: !!activeOrgId,
  });

  const activeEnv = envs.data?.find((e) => e.orgId === activeOrgId);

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

  const recentInstances = [...(instances.data ?? [])]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 5);
  const recentWorkspaces = [...(workspaces.data ?? [])]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 5);

  return (
    <div className="space-y-6">
      <section className="rounded-lg border p-4">
        <p className="text-xs uppercase text-muted-foreground">Active environment</p>
        <p className="mt-1 font-mono text-lg">{activeEnv?.name ?? "—"}</p>
        {activeEnv && (
          <p className="text-xs text-muted-foreground">
            namespace: <code>devhub-{activeEnv.name}</code>
          </p>
        )}
      </section>

      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile label="Environments" value={envs.data?.length} loading={envs.isLoading} />
        <StatTile label="App Instances" value={instances.data?.length} loading={instances.isLoading} />
        <StatTile label="Workspaces" value={workspaces.data?.length} loading={workspaces.isLoading} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-base">Recent App Instances</CardTitle>
            <Link href="/app-instances" className="text-xs text-primary underline">
              View all
            </Link>
          </CardHeader>
          <CardContent>
            {instances.isLoading ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading…
              </div>
            ) : recentInstances.length === 0 ? (
              <p className="text-sm text-muted-foreground">No app instances yet.</p>
            ) : (
              <ul className="space-y-2">
                {recentInstances.map((inst) => (
                  <li key={inst.name} className="flex flex-col gap-1 border-b pb-2 last:border-b-0 last:pb-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-sm">{inst.name}</span>
                      <span
                        className={`text-xs font-medium ${PHASE_TEXT_COLORS[inst.phase] ?? PHASE_TEXT_COLORS.Unknown}`}
                      >
                        {inst.phase}
                      </span>
                    </div>
                    {inst.connectionURL && (
                      <code
                        title={inst.connectionURL}
                        className="truncate font-mono text-xs text-muted-foreground"
                      >
                        {inst.connectionURL}
                      </code>
                    )}
                    {inst.url && (
                      <a
                        href={inst.url}
                        target="_blank"
                        rel="noreferrer"
                        className="truncate text-xs text-primary underline"
                      >
                        {inst.url}
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-base">Recent Workspaces</CardTitle>
            <Link href="/workspaces" className="text-xs text-primary underline">
              View all
            </Link>
          </CardHeader>
          <CardContent>
            {workspaces.isLoading ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading…
              </div>
            ) : recentWorkspaces.length === 0 ? (
              <p className="text-sm text-muted-foreground">No workspaces yet.</p>
            ) : (
              <ul className="space-y-2">
                {recentWorkspaces.map((ws) => (
                  <li key={ws.name} className="flex flex-col gap-1 border-b pb-2 last:border-b-0 last:pb-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-sm">{ws.name}</span>
                      <PhaseBadge phase={ws.phase} />
                    </div>
                    {ws.url && (
                      <a
                        href={ws.url}
                        target="_blank"
                        rel="noreferrer"
                        className="truncate text-xs text-primary underline"
                      >
                        {ws.url}
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function StatTile({
  label,
  value,
  loading,
}: {
  label: string;
  value: number | undefined;
  loading: boolean;
}) {
  return (
    <div className="rounded-lg border p-4">
      <p className="text-xs uppercase text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold">
        {loading ? <Loader2 className="h-5 w-5 animate-spin" /> : (value ?? 0)}
      </p>
    </div>
  );
}
