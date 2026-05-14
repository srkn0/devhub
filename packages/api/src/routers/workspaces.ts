import prisma from "@devhub/db";
import { TRPCError } from "@trpc/server";
import z from "zod";

import type { RequestHeaders } from "../context";
import { protectedProcedure, router } from "../index";
import { WORKSPACE_GROUP, WORKSPACE_PLURAL, WORKSPACE_VERSION } from "../k8s-constants";

interface WorkspaceObject {
  metadata: { name: string; namespace: string; creationTimestamp: string };
  spec: {
    repositories?: Array<{ url: string }>;
    sshKeySecretRef?: { name: string };
  };
  status?: { phase?: string; ready?: boolean };
}

interface WorkspaceList {
  items: WorkspaceObject[];
}

async function getActiveNamespace(
  activeOrganizationId: string | null | undefined,
  requestHeaders?: RequestHeaders,
): Promise<string> {
  const orgId = activeOrganizationId ?? requestHeaders?.get("x-organization-id") ?? null;
  if (!orgId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "No active environment. Switch to an environment first.",
    });
  }
  const env = await prisma.environment.findUnique({ where: { orgId } });
  if (!env) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Active environment not found in database" });
  }
  return `devhub-${env.envName}`;
}

export const workspacesRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    const namespace = await getActiveNamespace(
      (ctx.session.session as any).activeOrganizationId,
      ctx.requestHeaders,
    );
    try {
      const { body } = await ctx.k8sCustomObjects.listNamespacedCustomObject(
        WORKSPACE_GROUP,
        WORKSPACE_VERSION,
        namespace,
        WORKSPACE_PLURAL,
      );
      const list = body as unknown as WorkspaceList;
      return list.items.map((w) => ({
        name: w.metadata.name,
        repos: w.spec.repositories?.map((r) => r.url) ?? [],
        phase: w.status?.phase ?? "Unknown",
        ready: w.status?.ready ?? false,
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

  create: protectedProcedure
    .input(
      z.object({
        name: z.string().regex(/^[a-z0-9-]+$/, "lowercase alphanumeric and hyphens only"),
        repos: z.array(z.string()).default([]),
        sshKey: z.string().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const namespace = await getActiveNamespace(
        (ctx.session.session as any).activeOrganizationId,
        ctx.requestHeaders,
      );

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
        return { name: input.name, namespace };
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
    }),

  delete: protectedProcedure
    .input(z.object({ name: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const namespace = await getActiveNamespace(
        (ctx.session.session as any).activeOrganizationId,
        ctx.requestHeaders,
      );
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
      return { name: input.name };
    }),

  getForwardInfo: protectedProcedure
    .input(z.object({ name: z.string() }))
    .query(async ({ ctx, input }) => {
      const namespace = await getActiveNamespace(
        (ctx.session.session as any).activeOrganizationId,
        ctx.requestHeaders,
      );
      try {
        const { body } = await ctx.k8sCoreV1.listNamespacedPod(
          namespace,
          undefined,
          undefined,
          undefined,
          undefined,
          `app.kubernetes.io/instance=${input.name}`,
        );
        const pods = (body as any).items as any[];
        const pod = pods?.find((p: any) => p.status?.phase === "Running");
        if (!pod) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "No running pod found for this workspace",
          });
        }
        return { namespace, podName: pod.metadata.name as string, port: 8443 };
      } catch (err) {
        if (err instanceof TRPCError) throw err;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to get forward info",
          cause: err,
        });
      }
    }),
});
