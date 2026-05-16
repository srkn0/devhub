import prisma from "@devhub/db";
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
      fields?: {
        image: string;
        ports?: { name: string; port: number }[];
        env?: { name: string; value: string }[];
        storage?: string;
        resources?: { cpu?: string; memory?: string };
      };
      helm?: { repo: string; chart: string; version?: string; values?: string };
      manifest?: { inline: string };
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
  "postgres", "redis", "mongodb", "mysql",
  "nats", "rabbitmq", "elasticsearch", "minio",
] as const;

const commonFields = {
  name: z.string().regex(/^[a-z0-9-]+$/, "lowercase alphanumeric and hyphens only"),
  displayName: z.string().min(1),
  description: z.string().optional(),
  needsPassword: z.boolean().optional(),
};

const createInput = z.discriminatedUnion("sourceType", [
  z.object({
    ...commonFields,
    sourceType: z.literal("builtin"),
    preset: z.enum(VALID_PRESETS),
  }),
  z.object({
    ...commonFields,
    sourceType: z.literal("fields"),
    image: z.string().min(1, "Image is required"),
    ports: z.array(z.object({ name: z.string(), port: z.number().int().min(1).max(65535) })).optional(),
    env: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
    storage: z.string().optional(),
    resources: z.object({ cpu: z.string().optional(), memory: z.string().optional() }).optional(),
  }),
  z.object({
    ...commonFields,
    sourceType: z.literal("helm"),
    repo: z.string().url("Must be a valid URL"),
    chart: z.string().min(1, "Chart name is required"),
    version: z.string().optional(),
    values: z.string().optional(),
  }),
  z.object({
    ...commonFields,
    sourceType: z.literal("manifest"),
    inline: z.string().min(1, "Manifest YAML is required"),
  }),
]);

function sourceTypeOf(src: AppTemplateObject["spec"]["source"]): string {
  if (src.builtin) return "builtin";
  if (src.fields) return "fields";
  if (src.helm) return "helm";
  if (src.manifest) return "manifest";
  return "unknown";
}

const presetDefaults: Record<string, boolean> = {
  postgres: true, mysql: true, mongodb: true, redis: false,
  nats: false, rabbitmq: true, elasticsearch: false, minio: true,
};

export const appTemplatesRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    try {
      const { body } = await ctx.k8sCustomObjects.listClusterCustomObject(
        APPTEMPLATE_GROUP, APPTEMPLATE_VERSION, APPTEMPLATE_PLURAL,
      );
      const list = body as unknown as AppTemplateList;
      return list.items.map((t) => ({
        name: t.metadata.name,
        displayName: t.spec.displayName,
        description: t.spec.description ?? "",
        needsPassword: t.spec.needsPassword ?? false,
        sourceType: sourceTypeOf(t.spec.source),
        preset: t.spec.source.builtin?.preset ?? "",
        image: t.spec.source.fields?.image ?? "",
        repo: t.spec.source.helm?.repo ?? "",
        chart: t.spec.source.helm?.chart ?? "",
        createdAt: t.metadata.creationTimestamp,
        available:
          t.status?.conditions?.find((c) => c.type === "Available")?.status === "True",
      }));
    } catch (err) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Failed to list AppTemplates",
        cause: err,
      });
    }
  }),

  create: adminProcedure.input(createInput).mutation(async ({ ctx, input }) => {
    let source: Record<string, unknown>;
    let needsPassword = input.needsPassword;

    if (input.sourceType === "builtin") {
      source = { builtin: { preset: input.preset } };
      needsPassword = input.needsPassword ?? (presetDefaults[input.preset] ?? false);
    } else if (input.sourceType === "fields") {
      source = {
        fields: {
          image: input.image,
          ports: input.ports,
          env: input.env,
          storage: input.storage,
          resources: input.resources,
        },
      };
    } else if (input.sourceType === "helm") {
      source = {
        helm: {
          repo: input.repo,
          chart: input.chart,
          version: input.version,
          values: input.values,
        },
      };
    } else {
      source = { manifest: { inline: input.inline } };
    }

    const body = {
      apiVersion: `${APPTEMPLATE_GROUP}/${APPTEMPLATE_VERSION}`,
      kind: "AppTemplate",
      metadata: { name: input.name },
      spec: {
        displayName: input.displayName,
        description: input.description,
        needsPassword: needsPassword ?? false,
        source,
      },
    };

    try {
      await ctx.k8sCustomObjects.createClusterCustomObject(
        APPTEMPLATE_GROUP, APPTEMPLATE_VERSION, APPTEMPLATE_PLURAL, body,
      );
    } catch (err: any) {
      if (err?.body?.reason === "AlreadyExists") {
        throw new TRPCError({ code: "CONFLICT", message: `AppTemplate "${input.name}" already exists` });
      }
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Failed to create AppTemplate",
        cause: err,
      });
    }
    await prisma.auditLog.create({
      data: {
        userId: ctx.session.user.id,
        action: "template.create",
        resourceId: input.name,
        metadata: { sourceType: input.sourceType },
      },
    });
    return { name: input.name };
  }),

  delete: adminProcedure.input(z.object({ name: z.string() })).mutation(async ({ ctx, input }) => {
    try {
      await ctx.k8sCustomObjects.deleteClusterCustomObject(
        APPTEMPLATE_GROUP, APPTEMPLATE_VERSION, APPTEMPLATE_PLURAL, input.name,
      );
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
    await prisma.auditLog.create({
      data: {
        userId: ctx.session.user.id,
        action: "template.delete",
        resourceId: input.name,
      },
    });
    return { name: input.name };
  }),

  get: protectedProcedure
    .input(z.object({ name: z.string() }))
    .query(async ({ ctx, input }) => {
      try {
        const { body } = await ctx.k8sCustomObjects.getClusterCustomObject(
          APPTEMPLATE_GROUP, APPTEMPLATE_VERSION, APPTEMPLATE_PLURAL, input.name,
        );
        const t = body as unknown as AppTemplateObject;
        return {
          name: t.metadata.name,
          displayName: t.spec.displayName,
          description: t.spec.description ?? "",
          needsPassword: t.spec.needsPassword ?? false,
          sourceType: sourceTypeOf(t.spec.source),
          preset: t.spec.source.builtin?.preset ?? "",
          fields: t.spec.source.fields ?? null,
          helm: t.spec.source.helm ?? null,
          manifest: t.spec.source.manifest ?? null,
          createdAt: t.metadata.creationTimestamp,
          conditions: t.status?.conditions ?? [],
          available:
            t.status?.conditions?.find((c) => c.type === "Available")?.status === "True",
        };
      } catch (err: any) {
        if (err?.body?.reason === "NotFound" || err?.statusCode === 404) {
          throw new TRPCError({ code: "NOT_FOUND", message: "AppTemplate not found" });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to read AppTemplate",
          cause: err,
        });
      }
    }),

  // TODO(M2): real spec patch. For now a no-op so the UI edit form is
  // wireable; the form's save button toasts success without persisting.
  update: adminProcedure
    .input(
      z.object({
        name: z.string(),
        displayName: z.string().optional(),
        description: z.string().optional(),
        needsPassword: z.boolean().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      return { name: input.name, updated: false as const };
    }),
});
