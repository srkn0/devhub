import { TRPCError } from "@trpc/server";
import z from "zod";

import { adminProcedure, protectedProcedure, router } from "../index";
import {
  APPTEMPLATE_GROUP,
  APPTEMPLATE_PLURAL,
  APPTEMPLATE_VERSION,
} from "../k8s-constants";

interface AppTemplateObject {
  metadata: { name: string; creationTimestamp: string };
  spec: {
    displayName: string;
    description?: string;
    needsPassword?: boolean;
    source: {
      builtin?: { preset: string };
    };
  };
  status?: {
    conditions?: Array<{ type: string; status: string; message?: string }>;
  };
}

interface AppTemplateList {
  items: AppTemplateObject[];
}

const VALID_PRESETS = [
  "postgres",
  "redis",
  "mongodb",
  "mysql",
  "nats",
  "rabbitmq",
  "elasticsearch",
  "minio",
] as const;

export const appTemplatesRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    try {
      const { body } = await ctx.k8sCustomObjects.listClusterCustomObject(
        APPTEMPLATE_GROUP,
        APPTEMPLATE_VERSION,
        APPTEMPLATE_PLURAL,
      );
      const list = body as unknown as AppTemplateList;
      return list.items.map((t) => ({
        name: t.metadata.name,
        displayName: t.spec.displayName,
        description: t.spec.description ?? "",
        needsPassword: t.spec.needsPassword ?? false,
        preset: t.spec.source.builtin?.preset ?? "",
        createdAt: t.metadata.creationTimestamp,
        available:
          t.status?.conditions?.find((c) => c.type === "Available")?.status ===
          "True",
      }));
    } catch (err) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Failed to list AppTemplates",
        cause: err,
      });
    }
  }),

  create: adminProcedure
    .input(
      z.object({
        name: z.string().regex(/^[a-z0-9-]+$/, "lowercase alphanumeric and hyphens only"),
        displayName: z.string().min(1),
        description: z.string().optional(),
        preset: z.enum(VALID_PRESETS),
        needsPassword: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const presetDefaults: Record<string, { needsPassword: boolean }> = {
        postgres: { needsPassword: true },
        mysql: { needsPassword: true },
        mongodb: { needsPassword: true },
        redis: { needsPassword: false },
        nats: { needsPassword: false },
        rabbitmq: { needsPassword: true },
        elasticsearch: { needsPassword: false },
        minio: { needsPassword: true },
      };

      const body = {
        apiVersion: `${APPTEMPLATE_GROUP}/${APPTEMPLATE_VERSION}`,
        kind: "AppTemplate",
        metadata: { name: input.name },
        spec: {
          displayName: input.displayName,
          description: input.description,
          needsPassword: input.needsPassword ?? (presetDefaults[input.preset]?.needsPassword ?? false),
          source: { builtin: { preset: input.preset } },
        },
      };

      try {
        await ctx.k8sCustomObjects.createClusterCustomObject(
          APPTEMPLATE_GROUP,
          APPTEMPLATE_VERSION,
          APPTEMPLATE_PLURAL,
          body,
        );
        return { name: input.name };
      } catch (err: any) {
        if (err?.body?.reason === "AlreadyExists") {
          throw new TRPCError({
            code: "CONFLICT",
            message: `AppTemplate "${input.name}" already exists`,
          });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to create AppTemplate",
          cause: err,
        });
      }
    }),

  delete: adminProcedure
    .input(z.object({ name: z.string() }))
    .mutation(async ({ ctx, input }) => {
      try {
        await ctx.k8sCustomObjects.deleteClusterCustomObject(
          APPTEMPLATE_GROUP,
          APPTEMPLATE_VERSION,
          APPTEMPLATE_PLURAL,
          input.name,
        );
        return { name: input.name };
      } catch (err: any) {
        if (err?.body?.reason === "NotFound") {
          throw new TRPCError({ code: "NOT_FOUND", message: "AppTemplate not found" });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to delete AppTemplate",
          cause: err,
        });
      }
    }),
});
