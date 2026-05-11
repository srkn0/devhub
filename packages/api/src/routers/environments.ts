import prisma from "@devhub/db";
import { TRPCError } from "@trpc/server";
import z from "zod";

import { adminProcedure, router } from "../index";
import { DEVENV_GROUP, DEVENV_PLURAL, DEVENV_VERSION } from "../k8s-constants";

interface DevEnvObject {
  metadata: {
    name: string;
    creationTimestamp: string;
  };
  spec: {
    ownerEmail: string;
  };
  status?: {
    phase?: string;
    namespaceName?: string;
    conditions?: Array<{ type: string; status: string }>;
  };
}

interface DevEnvList {
  items: DevEnvObject[];
}

export const environmentsRouter = router({
  list: adminProcedure.query(async ({ ctx }) => {
    try {
      const { body } = await ctx.k8sCustomObjects.listClusterCustomObject(
        DEVENV_GROUP,
        DEVENV_VERSION,
        DEVENV_PLURAL,
      );
      const list = body as unknown as DevEnvList;
      return (list.items ?? []).map((item) => ({
        name: item.metadata.name,
        ownerEmail: item.spec.ownerEmail,
        phase: item.status?.phase ?? "Unknown",
        namespaceName: item.status?.namespaceName ?? "",
        createdAt: item.metadata.creationTimestamp,
      }));
    } catch (err) {
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Failed to list environments", cause: err });
    }
  }),

  create: adminProcedure
    .input(
      z.object({
        name: z.string().min(2).max(40).regex(/^[a-z0-9-]+$/, "Lowercase alphanumeric and hyphens only"),
        ownerEmail: z.string().email(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const existing = await prisma.userEnvironment.findUnique({ where: { envName: input.name } });
      if (existing) {
        throw new TRPCError({ code: "CONFLICT", message: `Environment "${input.name}" already exists` });
      }

      const owner = await prisma.user.findUnique({ where: { email: input.ownerEmail } });
      if (!owner) {
        throw new TRPCError({ code: "NOT_FOUND", message: `No user found with email "${input.ownerEmail}"` });
      }

      try {
        await ctx.k8sCustomObjects.createClusterCustomObject(
          DEVENV_GROUP,
          DEVENV_VERSION,
          DEVENV_PLURAL,
          {
            apiVersion: `${DEVENV_GROUP}/${DEVENV_VERSION}`,
            kind: "DeveloperEnvironment",
            metadata: { name: input.name },
            spec: { ownerEmail: input.ownerEmail },
          },
        );
      } catch (err) {
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Failed to create environment in Kubernetes", cause: err });
      }

      await prisma.userEnvironment.create({
        data: { userId: owner.id, envName: input.name, ownerEmail: input.ownerEmail },
      });

      await prisma.auditLog.create({
        data: { userId: ctx.session.user.id, action: "env.create", resourceId: input.name, metadata: { ownerEmail: input.ownerEmail } },
      });

      return { name: input.name, ownerEmail: input.ownerEmail };
    }),

  delete: adminProcedure
    .input(z.object({ name: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      try {
        await ctx.k8sCustomObjects.deleteClusterCustomObject(
          DEVENV_GROUP,
          DEVENV_VERSION,
          DEVENV_PLURAL,
          input.name,
        );
      } catch (err: unknown) {
        if ((err as { statusCode?: number }).statusCode !== 404) {
          throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Failed to delete environment", cause: err });
        }
      }

      await prisma.userEnvironment.deleteMany({ where: { envName: input.name } });
      await prisma.auditLog.create({
        data: { userId: ctx.session.user.id, action: "env.delete", resourceId: input.name },
      });

      return { deleted: input.name };
    }),

  getStatus: adminProcedure
    .input(z.object({ name: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      try {
        const { body } = await ctx.k8sCustomObjects.getClusterCustomObject(
          DEVENV_GROUP,
          DEVENV_VERSION,
          DEVENV_PLURAL,
          input.name,
        );
        const obj = body as unknown as DevEnvObject;
        return {
          name: obj.metadata.name,
          phase: obj.status?.phase ?? "Unknown",
          namespaceName: obj.status?.namespaceName ?? "",
          conditions: obj.status?.conditions ?? [],
        };
      } catch (err: unknown) {
        if ((err as { statusCode?: number }).statusCode === 404) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Environment not found" });
        }
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", cause: err });
      }
    }),
});
