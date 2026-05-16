import prisma from "@devhub/db";
import { TRPCError } from "@trpc/server";
import z from "zod";

import { router } from "../index";
import { WORKSPACE_GROUP, WORKSPACE_PLURAL, WORKSPACE_VERSION } from "../k8s-constants";
import { readObjectEvents } from "../lib/k8s-events";
import { formatBytes, formatCpuMilli, readPodMetrics } from "../lib/k8s-metrics";
import { listPodsForObject } from "../lib/k8s-pods";
import { tenantProcedure } from "../lib/tenancy";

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
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Failed to list Workspaces",
        cause: err,
      });
    }
  }),

  create: tenantProcedure
    .input(
      z.object({
        name: z.string().regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/, "lowercase alphanumeric and hyphens only, no leading/trailing hyphens").max(63),
        repos: z.array(z.string().max(2048)).max(32).default([]),
        sshKey: z.string().max(16 * 1024).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const namespace = ctx.namespace;

      if (input.sshKey) {
        const secretBody = {
          apiVersion: "v1",
          kind: "Secret",
          metadata: { name: `${input.name}-ssh-key`, namespace },
          type: "Opaque",
          data: { id_ed25519: Buffer.from(input.sshKey).toString("base64") },
        };
        try {
          await ctx.k8sCoreV1.createNamespacedSecret(namespace, secretBody as any);
        } catch (err: any) {
          if (err?.body?.reason === "AlreadyExists") {
            throw new TRPCError({
              code: "CONFLICT",
              message: `SSH key secret for "${input.name}" already exists`,
            });
          }
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Failed to create SSH key secret",
            cause: err,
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
        await ctx.k8sCustomObjects.createNamespacedCustomObject(
          WORKSPACE_GROUP,
          WORKSPACE_VERSION,
          namespace,
          WORKSPACE_PLURAL,
          body,
        );
      } catch (err: any) {
        if (input.sshKey) {
          try {
            await ctx.k8sCoreV1.deleteNamespacedSecret(`${input.name}-ssh-key`, namespace);
          } catch {}
        }
        if (err?.body?.reason === "AlreadyExists") {
          throw new TRPCError({
            code: "CONFLICT",
            message: `Workspace "${input.name}" already exists`,
          });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to create Workspace",
          cause: err,
        });
      }
      await prisma.auditLog.create({
        data: {
          userId: ctx.session.user.id,
          action: "workspace.create",
          resourceId: input.name,
          metadata: {
            envName: ctx.env.envName,
            repos: input.repos.length,
            sshKey: !!input.sshKey,
          },
        },
      });
      return { name: input.name, namespace };
    }),

  delete: tenantProcedure
    .input(z.object({ name: z.string() }))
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
      } catch (err: any) {
        if (err?.body?.reason === "NotFound") {
          throw new TRPCError({ code: "NOT_FOUND", message: "Workspace not found" });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to delete Workspace",
          cause: err,
        });
      }
      try {
        await ctx.k8sCoreV1.deleteNamespacedSecret(`${input.name}-ssh-key`, namespace);
      } catch {}
      await prisma.auditLog.create({
        data: {
          userId: ctx.session.user.id,
          action: "workspace.delete",
          resourceId: input.name,
          metadata: { envName: ctx.env.envName },
        },
      });
      return { name: input.name };
    }),

  update: tenantProcedure
    .input(
      z.object({
        name: z.string(),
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
          } catch {
            /* secret may not exist; ignore */
          }
        } else {
          const secretBody = {
            apiVersion: "v1",
            kind: "Secret",
            metadata: { name: secretName, namespace },
            type: "Opaque",
            data: { id_ed25519: Buffer.from(input.sshKey).toString("base64") },
          };
          try {
            // Try replace first; fall back to create.
            await ctx.k8sCoreV1.replaceNamespacedSecret(
              secretName,
              namespace,
              secretBody as any,
            );
          } catch (err: any) {
            if (err?.body?.reason === "NotFound" || err?.statusCode === 404) {
              await ctx.k8sCoreV1.createNamespacedSecret(namespace, secretBody as any);
            } else {
              throw new TRPCError({
                code: "INTERNAL_SERVER_ERROR",
                message: "Failed to update SSH key secret",
                cause: err,
              });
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
      } catch (err: any) {
        if (err?.body?.reason === "NotFound" || err?.statusCode === 404) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Workspace not found" });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to update Workspace",
          cause: err,
        });
      }

      await prisma.auditLog.create({
        data: {
          userId: ctx.session.user.id,
          action: "workspace.update",
          resourceId: input.name,
          metadata: {
            envName: ctx.env.envName,
            fields: Object.keys(patch.spec),
          },
        },
      });

      return { name: input.name, updated: true as const };
    }),

  get: tenantProcedure
    .input(z.object({ name: z.string() }))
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
      } catch (err: any) {
        if (err?.body?.reason === "NotFound" || err?.statusCode === 404) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Workspace not found" });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to read Workspace",
          cause: err,
        });
      }
    }),

  events: tenantProcedure
    .input(z.object({ name: z.string() }))
    .query(async ({ ctx, input }) => readObjectEvents(ctx, ctx.namespace, input.name)),

  pods: tenantProcedure
    .input(z.object({ name: z.string() }))
    .query(async ({ ctx, input }) => listPodsForObject(ctx, ctx.namespace, input.name)),

  metrics: tenantProcedure
    .input(z.object({ name: z.string() }))
    .query(async ({ ctx, input }) => {
      const summary = await readPodMetrics(ctx, ctx.namespace, input.name);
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
    .input(z.object({ name: z.string() }))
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
      } catch (err: any) {
        if (err?.body?.reason === "NotFound" || err?.statusCode === 404) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: `Workspace "${input.name}" not found or pod not yet provisioned`,
          });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to restart workspace",
          cause: err,
        });
      }
      await prisma.auditLog.create({
        data: {
          userId: ctx.session.user.id,
          action: "workspace.restart",
          resourceId: input.name,
          metadata: { envName: ctx.env.envName },
        },
      });
      return { name: input.name, restarted: true as const };
    }),
});

