import prisma from "@devhub/db";
import type { CustomObjectsApi } from "@kubernetes/client-node";

import { ENVIRONMENT_GROUP, ENVIRONMENT_VERSION } from "../../k8s-constants";
import { isK8sNotFound } from "../../lib/k8s-errors";

// All dev-environment namespaces follow `devhub-<envName>` (set by the
// operator's Environment reconciler at
// environment_resources.go). Single source of truth so the admin
// routes never drift from the operator.
export function namespaceForEnv(envName: string): string {
  return `devhub-${envName}`;
}

// Counts the items in a cluster-scoped CR list response. The k8s client
// types `body` as `unknown`, so we narrow defensively.
export function countCRItems(body: unknown): number {
  if (typeof body !== "object" || body === null) return 0;
  const items = (body as { items?: unknown }).items;
  return Array.isArray(items) ? items.length : 0;
}

// Shared by instancesRouter + workspacesRouter — the minimal namespaced-CR
// shape we project on detail pages.
export interface NamespacedCR {
  metadata?: {
    name?: string;
    namespace?: string;
    creationTimestamp?: string;
    annotations?: Record<string, string>;
    labels?: Record<string, string>;
  };
  spec?: Record<string, unknown>;
  status?: Record<string, unknown>;
}

// Lists CRs of one plural across every environment namespace by fanning
// out one List per env. Returns the items in deterministic env-creation
// order (most-recent first), and skips namespaces where the list fails
// (env CR deleted but DB row lingering, RBAC drift, etc — NotFound stays
// silent; anything else logs).
export async function listAcrossEnvs(
  ctx: { k8sCustomObjects: CustomObjectsApi },
  plural: string,
): Promise<Array<NamespacedCR & { envName: string }>> {
  const envs = await prisma.environment.findMany({
    orderBy: { createdAt: "desc" },
    select: { envName: true },
  });
  const lists = await Promise.all(
    envs.map(async (env) => {
      try {
        const { body } = await ctx.k8sCustomObjects.listNamespacedCustomObject(
          ENVIRONMENT_GROUP, ENVIRONMENT_VERSION, namespaceForEnv(env.envName), plural,
        );
        const items = (body as { items?: NamespacedCR[] }).items ?? [];
        return items.map((it) => ({ ...it, envName: env.envName }));
      } catch (err) {
        if (!isK8sNotFound(err)) {
          console.error("[admin.listAcrossEnvs] namespaced CR list failed", {
            envName: env.envName,
            plural,
            err: (err as Error).message,
          });
        }
        return [] as Array<NamespacedCR & { envName: string }>;
      }
    }),
  );
  return lists.flat();
}
