import prisma from "@devhub/db";
import type { V1Secret } from "@kubernetes/client-node";
import { TRPCError } from "@trpc/server";
import z from "zod";

import { router } from "../index";
import { WORKSPACE_GROUP, WORKSPACE_PLURAL, WORKSPACE_VERSION } from "../k8s-constants";
import { writeAudit } from "../lib/audit";
import { AUDIT_ACTIONS } from "../lib/audit-actions";
import { readObjectEvents } from "../lib/k8s-events";
import { isK8sNotFound, k8sErrorToTRPC } from "../lib/k8s-errors";
import { formatBytes, formatCpuMilli, readPodMetrics } from "../lib/k8s-metrics";
import { k8sName } from "../lib/k8s-names";
import { listPodsForObject } from "../lib/k8s-pods";
import { workspacePodSelector } from "../lib/k8s-selectors";
import { enforceQuota, namespaceLockKey, tenantProcedure } from "../lib/tenancy";

// Build the SSH-key Secret used by code-server. Typed so any future drift in
// V1Secret's shape surfaces at compile time instead of needing `as any`.
function buildSSHKeySecret(name: string, namespace: string, sshKey: string): V1Secret {
  return {
    apiVersion: "v1",
    kind: "Secret",
    metadata: { name: `${name}-ssh-key`, namespace },
    type: "Opaque",
    data: { id_ed25519: Buffer.from(sshKey).toString("base64") },
  };
}

interface WorkspaceObject {
  metadata: { name: string; namespace: string; creationTimestamp: string };
  spec: {
    repositories?: Array<{ url: string }>;
    sshKeySecretRef?: { name: string };
  };
  status?: {
    phase?: string;
    ready?: boolean;
    url?: string;
    conditions?: Array<{ type: string; status: string; reason?: string; message?: string }>;
  };
}

interface WorkspaceList {
  items: WorkspaceObject[];
}

export const workspacesRouter = router({
  list: tenantProcedure.query(async ({ ctx }) => {
    try {
      const { body } = await ctx.k8sCustomObjects.listNamespacedCustomObject(
        WORKSPACE_GROUP,
        WORKSPACE_VERSION,
        ctx.namespace,
        WORKSPACE_PLURAL,
      );
      const list = body as unknown as WorkspaceList;
      return list.items.map((w) => ({
        name: w.metadata.name,
        namespace: w.metadata.namespace,
        repos: w.spec.repositories?.map((r) => r.url) ?? [],
        phase: w.status?.phase ?? "Unknown",
        ready: w.status?.ready ?? false,
        url: w.status?.url ?? "",
        createdAt: w.metadata.creationTimestamp,
      }));
    } catch (err) {
      throw k8sErrorToTRPC(err, { fallback: "Failed to list Workspaces" });
    }
  }),

  create: tenantProcedure
    .input(
      z.object({
        // Shared k8sName() helper — same RFC 1123 DNS-label validation every
        // other workspace procedure uses, instead of an inline regex that can
        // drift out of step with it.
        name: k8sName(),
        repos: z.array(z.string().max(2048)).max(32).default([]),
        sshKey: z.string().max(16 * 1024).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const namespace = ctx.namespace;

      if (input.sshKey) {
        try {
          await ctx.k8sCoreV1.createNamespacedSecret(namespace, buildSSHKeySecret(input.name, namespace, input.sshKey));
        } catch (err) {
          throw k8sErrorToTRPC(err, {
            fallback: "Failed to create SSH key secret",
            alreadyExistsMessage: `SSH key secret for "${input.name}" already exists`,
          });
        }
      }

      const body = {
        apiVersion: `${WORKSPACE_GROUP}/${WORKSPACE_VERSION}`,
        kind: "Workspace",
        metadata: { name: input.name, namespace },
        spec: {
          repositories: input.repos.map((url) => ({ url })),
          ...(input.sshKey ? { sshKeySecretRef: { name: `${input.name}-ssh-key` } } : {}),
        },
      };

      try {
        // Quota check + K8s create run inside one Postgres transaction holding
        // a namespace-scoped advisory lock so two concurrent creates can't
        // both pass the cap (TOCTOU). pg_advisory_xact_lock auto-releases at
        // transaction end, so the lock spans the LIST (inside enforceQuota)
        // and the create. This pins a DB connection across a K8s call —
        // acceptable on this low-frequency, human-driven path.
        await prisma.$transaction(async (tx) => {
          // $executeRaw, not $queryRaw: pg_advisory_xact_lock returns SQL
          // `void`, and Prisma's pg driver adapter throws
          // UnsupportedNativeDataType when it tries to deserialize a void
          // result column. $executeRaw only reports the row count, so the
          // void column is never type-mapped.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${namespaceLockKey(namespace)})`;
          await enforceQuota(ctx.k8sCustomObjects, ctx.env, namespace, "workspace");
          await ctx.k8sCustomObjects.createNamespacedCustomObject(
            WORKSPACE_GROUP,
            WORKSPACE_VERSION,
            namespace,
            WORKSPACE_PLURAL,
            body,
          );
        });
      } catch (err) {
        if (input.sshKey) {
          // Roll back the SSH-key Secret we just created. NotFound is fine
          // (the create may have raced with something else); anything else
          // is a real leak — log it so a stuck Secret doesn't poison the
          // next create of the same workspace name.
          try {
            await ctx.k8sCoreV1.deleteNamespacedSecret(`${input.name}-ssh-key`, namespace);
          } catch (cleanupErr) {
            if (!isK8sNotFound(cleanupErr)) {
              console.error("[workspaces] ssh key rollback failed", {
                workspace: input.name,
                namespace,
                err: (cleanupErr as Error).message,
              });
            }
          }
        }
        // enforceQuota throws a well-formed TRPCError (FORBIDDEN quota /
        // INTERNAL_SERVER_ERROR on LIST failure) — preserve it; only raw K8s
        // errors from the create need mapping.
        if (err instanceof TRPCError) throw err;
        throw k8sErrorToTRPC(err, {
          fallback: "Failed to create Workspace",
          alreadyExistsMessage: `Workspace "${input.name}" already exists`,
        });
      }
      await writeAudit({
        userId: ctx.session.user.id,
        organizationId: ctx.env.orgId,
        action: AUDIT_ACTIONS.workspaceCreate,
        resourceId: input.name,
        metadata: {
          envName: ctx.env.envName,
          repos: input.repos.length,
          sshKey: !!input.sshKey,
        },
      });
      return { name: input.name, namespace };
    }),

  delete: tenantProcedure
    .input(z.object({ name: k8sName() }))
    .mutation(async ({ ctx, input }) => {
      const namespace = ctx.namespace;
      try {
        await ctx.k8sCustomObjects.deleteNamespacedCustomObject(
          WORKSPACE_GROUP,
          WORKSPACE_VERSION,
          namespace,
          WORKSPACE_PLURAL,
          input.name,
        );
      } catch (err) {
        throw k8sErrorToTRPC(err, {
          fallback: "Failed to delete Workspace",
          notFoundMessage: "Workspace not found",
        });
      }
      // SSH-key Secret cleanup. NotFound is expected (workspace may never have
      // had a key); other errors leak a Secret across re-creates with the same name.
      try {
        await ctx.k8sCoreV1.deleteNamespacedSecret(`${input.name}-ssh-key`, namespace);
      } catch (err) {
        if (!isK8sNotFound(err)) {
          console.error("[workspaces] ssh key cleanup failed on delete", {
            workspace: input.name,
            namespace,
            err: (err as Error).message,
          });
        }
      }
      await writeAudit({
        userId: ctx.session.user.id,
        organizationId: ctx.env.orgId,
        action: AUDIT_ACTIONS.workspaceDelete,
        resourceId: input.name,
        metadata: { envName: ctx.env.envName },
      });
      return { name: input.name };
    }),

  update: tenantProcedure
    .input(
      z.object({
        name: k8sName(),
        repos: z.array(z.string().max(2048)).max(32).optional(),
        sshKey: z.string().max(16 * 1024).optional(), // empty string clears the secret
        cpu: z.string().max(32).optional(),
        memory: z.string().max(32).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const namespace = ctx.namespace;

      // SSH key handling — create / update / delete the workspace's named secret.
      const secretName = `${input.name}-ssh-key`;
      if (input.sshKey !== undefined) {
        if (input.sshKey === "") {
          try {
            await ctx.k8sCoreV1.deleteNamespacedSecret(secretName, namespace);
          } catch (err) {
            // Secret may not exist (workspace never had a key) — benign.
            // Any other error means we couldn't clear it; surface so the
            // operator doesn't strip the SecretRef from the Workspace
            // while the Secret is still around.
            if (!isK8sNotFound(err)) {
              throw k8sErrorToTRPC(err, { fallback: "Failed to delete SSH key secret" });
            }
          }
        } else {
          const secretBody = buildSSHKeySecret(input.name, namespace, input.sshKey);
          try {
            // Try replace first; fall back to create.
            await ctx.k8sCoreV1.replaceNamespacedSecret(secretName, namespace, secretBody);
          } catch (err) {
            if (isK8sNotFound(err)) {
              await ctx.k8sCoreV1.createNamespacedSecret(namespace, secretBody);
            } else {
              throw k8sErrorToTRPC(err, { fallback: "Failed to update SSH key secret" });
            }
          }
        }
      }

      // Build spec patch — merge-patch+json so nulls actually clear fields.
      const patch: { spec: Record<string, unknown> } = { spec: {} };
      if (input.repos) {
        patch.spec.repositories = input.repos.map((url) => ({ url }));
      }
      if (input.cpu !== undefined || input.memory !== undefined) {
        patch.spec.resources = {
          ...(input.cpu !== undefined ? { cpu: input.cpu } : {}),
          ...(input.memory !== undefined ? { memory: input.memory } : {}),
        };
      }
      if (input.sshKey !== undefined) {
        patch.spec.sshKeySecretRef = input.sshKey === "" ? null : { name: secretName };
      }

      if (Object.keys(patch.spec).length === 0) {
        return { name: input.name, updated: false as const };
      }

      try {
        await ctx.k8sCustomObjects.patchNamespacedCustomObject(
          WORKSPACE_GROUP,
          WORKSPACE_VERSION,
          namespace,
          WORKSPACE_PLURAL,
          input.name,
          patch,
          undefined,
          undefined,
          undefined,
          { headers: { "Content-Type": "application/merge-patch+json" } },
        );
      } catch (err) {
        throw k8sErrorToTRPC(err, {
          fallback: "Failed to update Workspace",
          notFoundMessage: "Workspace not found",
        });
      }

      await writeAudit({
        userId: ctx.session.user.id,
        organizationId: ctx.env.orgId,
        action: AUDIT_ACTIONS.workspaceUpdate,
        resourceId: input.name,
        metadata: {
          envName: ctx.env.envName,
          fields: Object.keys(patch.spec),
        },
      });

      return { name: input.name, updated: true as const };
    }),

  get: tenantProcedure
    .input(z.object({ name: k8sName() }))
    .query(async ({ ctx, input }) => {
      try {
        const { body } = await ctx.k8sCustomObjects.getNamespacedCustomObject(
          WORKSPACE_GROUP,
          WORKSPACE_VERSION,
          ctx.namespace,
          WORKSPACE_PLURAL,
          input.name,
        );
        const w = body as unknown as WorkspaceObject;
        return {
          name: w.metadata.name,
          namespace: w.metadata.namespace,
          repos: w.spec.repositories?.map((r) => r.url) ?? [],
          sshKey: w.spec.sshKeySecretRef?.name ?? "",
          phase: w.status?.phase ?? "Unknown",
          ready: w.status?.ready ?? false,
          url: w.status?.url ?? "",
          conditions: w.status?.conditions ?? [],
          createdAt: w.metadata.creationTimestamp,
        };
      } catch (err) {
        throw k8sErrorToTRPC(err, {
          fallback: "Failed to read Workspace",
          notFoundMessage: "Workspace not found",
        });
      }
    }),

  events: tenantProcedure
    .input(z.object({ name: k8sName() }))
    .query(async ({ ctx, input }) =>
      readObjectEvents(ctx, ctx.namespace, input.name, workspacePodSelector(input.name)),
    ),

  pods: tenantProcedure
    .input(z.object({ name: k8sName() }))
    .query(async ({ ctx, input }) =>
      listPodsForObject(ctx, ctx.namespace, input.name, workspacePodSelector(input.name)),
    ),

  metrics: tenantProcedure
    .input(z.object({ name: k8sName() }))
    .query(async ({ ctx, input }) => {
      const summary = await readPodMetrics(ctx, ctx.namespace, input.name, workspacePodSelector(input.name));
      if (!summary) return null;
      return {
        cpu: formatCpuMilli(summary.cpuMilli),
        memory: formatBytes(summary.memoryBytes),
        cpuMilli: summary.cpuMilli,
        memoryBytes: summary.memoryBytes,
        podCount: summary.podCount,
      };
    }),

  restart: tenantProcedure
    .input(z.object({ name: k8sName() }))
    .mutation(async ({ ctx, input }) => {
      const namespace = ctx.namespace;
      const patch = {
        spec: {
          template: {
            metadata: {
              annotations: {
                "kubectl.kubernetes.io/restartedAt": new Date().toISOString(),
              },
            },
          },
        },
      };
      try {
        await ctx.k8sAppsV1.patchNamespacedDeployment(
          input.name,
          namespace,
          patch,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { headers: { "Content-Type": "application/strategic-merge-patch+json" } },
        );
      } catch (err) {
        throw k8sErrorToTRPC(err, {
          fallback: "Failed to restart workspace",
          notFoundMessage: `Workspace "${input.name}" not found or pod not yet provisioned`,
        });
      }
      await writeAudit({
        userId: ctx.session.user.id,
        organizationId: ctx.env.orgId,
        action: AUDIT_ACTIONS.workspaceRestart,
        resourceId: input.name,
        metadata: { envName: ctx.env.envName },
      });
      return { name: input.name, restarted: true as const };
    }),
});
