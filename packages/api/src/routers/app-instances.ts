import prisma from "@devhub/db";
import { TRPCError } from "@trpc/server";
import z from "zod";

import type { RequestHeaders } from "../context";

import { protectedProcedure, router } from "../index";
import {
  APPINSTANCE_GROUP,
  APPINSTANCE_PLURAL,
  APPINSTANCE_VERSION,
} from "../k8s-constants";

interface AppInstanceObject {
  metadata: { name: string; namespace: string; creationTimestamp: string };
  spec: { templateRef: string; storage?: string };
  status?: {
    phase?: string;
    ready?: boolean;
    credentialsSecret?: string;
    conditions?: Array<{ type: string; status: string; message?: string }>;
  };
}

interface AppInstanceList {
  items: AppInstanceObject[];
}

async function getActiveNamespace(
  activeOrganizationId: string | null | undefined,
  requestHeaders?: RequestHeaders,
): Promise<string> {
  // API-key callers (CLI) pass x-organization-id header since their session has no activeOrganizationId
  const orgId = activeOrganizationId ?? requestHeaders?.get("x-organization-id") ?? null;
  if (!orgId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "No active environment. Switch to an environment first.",
    });
  }
  const env = await prisma.environment.findUnique({
    where: { orgId },
  });
  if (!env) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Active environment not found in database",
    });
  }
  return `devhub-${env.envName}`;
}

export const appInstancesRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    const namespace = await getActiveNamespace(
      (ctx.session.session as any).activeOrganizationId,
      ctx.requestHeaders,
    );
    try {
      const { body } = await ctx.k8sCustomObjects.listNamespacedCustomObject(
        APPINSTANCE_GROUP,
        APPINSTANCE_VERSION,
        namespace,
        APPINSTANCE_PLURAL,
      );
      const list = body as unknown as AppInstanceList;
      return list.items.map((i) => ({
        name: i.metadata.name,
        namespace: i.metadata.namespace,
        templateRef: i.spec.templateRef,
        storage: i.spec.storage ?? "",
        phase: i.status?.phase ?? "Unknown",
        ready: i.status?.ready ?? false,
        credentialsSecret: i.status?.credentialsSecret ?? "",
        createdAt: i.metadata.creationTimestamp,
      }));
    } catch (err) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Failed to list AppInstances",
        cause: err,
      });
    }
  }),

  create: protectedProcedure
    .input(
      z.object({
        name: z.string().regex(/^[a-z0-9-]+$/, "lowercase alphanumeric and hyphens only"),
        templateRef: z.string(),
        storage: z.string().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const namespace = await getActiveNamespace(
        (ctx.session.session as any).activeOrganizationId,
        ctx.requestHeaders,
      );

      const body = {
        apiVersion: `${APPINSTANCE_GROUP}/${APPINSTANCE_VERSION}`,
        kind: "AppInstance",
        metadata: { name: input.name, namespace },
        spec: {
          templateRef: input.templateRef,
          ...(input.storage ? { storage: input.storage } : {}),
        },
      };

      try {
        await ctx.k8sCustomObjects.createNamespacedCustomObject(
          APPINSTANCE_GROUP,
          APPINSTANCE_VERSION,
          namespace,
          APPINSTANCE_PLURAL,
          body,
        );
        return { name: input.name, namespace };
      } catch (err: any) {
        if (err?.body?.reason === "AlreadyExists") {
          throw new TRPCError({
            code: "CONFLICT",
            message: `AppInstance "${input.name}" already exists`,
          });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to create AppInstance",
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
          APPINSTANCE_GROUP,
          APPINSTANCE_VERSION,
          namespace,
          APPINSTANCE_PLURAL,
          input.name,
        );
        return { name: input.name };
      } catch (err: any) {
        if (err?.body?.reason === "NotFound") {
          throw new TRPCError({ code: "NOT_FOUND", message: "AppInstance not found" });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to delete AppInstance",
          cause: err,
        });
      }
    }),

  getCredentials: protectedProcedure
    .input(z.object({ name: z.string() }))
    .query(async ({ ctx, input }) => {
      const namespace = await getActiveNamespace(
        (ctx.session.session as any).activeOrganizationId,
        ctx.requestHeaders,
      );
      const secretName = `${input.name}-credentials`;
      try {
        const { body } = await ctx.k8sCoreV1.readNamespacedSecret(
          secretName,
          namespace,
        );
        const secret = body as { data?: Record<string, string> };
        if (!secret.data) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Credentials secret has no data",
          });
        }
        const decoded: Record<string, string> = {};
        for (const [k, v] of Object.entries(secret.data)) {
          decoded[k] = Buffer.from(v, "base64").toString("utf8");
        }
        return decoded;
      } catch (err: any) {
        if (err instanceof TRPCError) throw err;
        if (err?.body?.reason === "NotFound") {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "No credentials found for this instance",
          });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to fetch credentials",
          cause: err,
        });
      }
    }),
});
