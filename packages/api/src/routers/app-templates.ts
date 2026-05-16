import prisma from "@devhub/db";
import { TRPCError } from "@trpc/server";
import z from "zod";

import { protectedProcedure, router } from "../index";
import {
  APPTEMPLATE_GROUP,
  APPTEMPLATE_PLURAL,
  APPTEMPLATE_VERSION,
} from "../k8s-constants";

interface AppTemplateObject {
  metadata: {
    name: string;
    creationTimestamp: string;
    labels?: Record<string, string>;
    annotations?: Record<string, string>;
  };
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

const BUILTIN_LABEL = "devhub.srkn.me/builtin";
const CREATED_BY_ANNOTATION = "devhub.srkn.me/created-by";

function isBuiltin(t: AppTemplateObject): boolean {
  return t.metadata.labels?.[BUILTIN_LABEL] === "true";
}

function createdBy(t: AppTemplateObject): string {
  return t.metadata.annotations?.[CREATED_BY_ANNOTATION] ?? "";
}

// authorizeMutation enforces:
//   - builtin templates: admin role required
//   - user-created templates: creator or admin
//   - legacy templates without an owner annotation: admin only
function authorizeMutation(t: AppTemplateObject, userId: string, role: string | undefined): void {
  const isAdmin = role === "admin";
  if (isBuiltin(t)) {
    if (!isAdmin) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Built-in templates can only be modified by an admin",
      });
    }
    return;
  }
  const owner = createdBy(t);
  if (!owner) {
    if (!isAdmin) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "This template has no recorded owner; admin only",
      });
    }
    return;
  }
  if (owner !== userId && !isAdmin) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only the creator or an admin can modify this template",
    });
  }
}

async function fetchTemplate(
  ctx: { k8sCustomObjects: { getClusterCustomObject: (g: string, v: string, p: string, n: string) => Promise<{ body: unknown }> } },
  name: string,
): Promise<AppTemplateObject> {
  try {
    const { body } = await ctx.k8sCustomObjects.getClusterCustomObject(
      APPTEMPLATE_GROUP, APPTEMPLATE_VERSION, APPTEMPLATE_PLURAL, name,
    );
    return body as AppTemplateObject;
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

// Rejects Helm values blobs that look like raw Kubernetes manifests (the
// classic "set apiVersion/kind at the root to inject a privileged resource"
// trick). Real values files set keys like `replicaCount` or `image:` at the
// root — never `apiVersion`/`kind`. A multi-document YAML (--- separators)
// is also rejected.
const HELM_FORBIDDEN_ROOT_KEY = /^(apiVersion|kind|metadata)\s*:/m;
const HELM_DOC_SEPARATOR = /^---\s*$/m;
function validateHelmValues(values: string): void {
  if (HELM_DOC_SEPARATOR.test(values)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Helm values may not contain multi-document separators (---).",
    });
  }
  if (HELM_FORBIDDEN_ROOT_KEY.test(values)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Helm values must not declare top-level apiVersion, kind, or metadata.",
    });
  }
}

const createInput = z.discriminatedUnion("sourceType", [
  z.object({
    ...commonFields,
    sourceType: z.literal("builtin"),
    preset: z.enum(VALID_PRESETS),
  }),
  z.object({
    ...commonFields,
    sourceType: z.literal("fields"),
    image: z.string().min(1, "Image is required").max(512),
    ports: z.array(z.object({ name: z.string().max(63), port: z.number().int().min(1).max(65535) })).max(16).optional(),
    env: z.array(z.object({ name: z.string().max(256), value: z.string().max(8192) })).max(64).optional(),
    storage: z.string().max(32).optional(),
    resources: z.object({ cpu: z.string().max(32).optional(), memory: z.string().max(32).optional() }).optional(),
  }),
  z.object({
    ...commonFields,
    sourceType: z.literal("helm"),
    repo: z.string().url("Must be a valid URL").max(2048),
    chart: z.string().min(1, "Chart name is required").max(256),
    version: z.string().max(64).optional(),
    values: z.string().max(64 * 1024).optional(),
  }),
  z.object({
    ...commonFields,
    sourceType: z.literal("manifest"),
    inline: z.string().min(1, "Manifest YAML is required").max(256 * 1024),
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
        builtin: isBuiltin(t),
        createdBy: createdBy(t),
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

  create: protectedProcedure.input(createInput).mutation(async ({ ctx, input }) => {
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
      if (input.values) validateHelmValues(input.values);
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
      metadata: {
        name: input.name,
        annotations: { [CREATED_BY_ANNOTATION]: ctx.session.user.id },
      },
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

  delete: protectedProcedure.input(z.object({ name: z.string() })).mutation(async ({ ctx, input }) => {
    const t = await fetchTemplate(ctx, input.name);
    const userId = ctx.session.user.id;
    const role = (ctx.session.user as { role?: string }).role;
    authorizeMutation(t, userId, role);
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
        userId,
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
          builtin: isBuiltin(t),
          createdBy: createdBy(t),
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

  update: protectedProcedure
    .input(
      z.object({
        name: z.string(),
        displayName: z.string().min(1).optional(),
        description: z.string().optional(),
        needsPassword: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const t = await fetchTemplate(ctx, input.name);
      const userId = ctx.session.user.id;
      const role = (ctx.session.user as { role?: string }).role;
      authorizeMutation(t, userId, role);
      const patch: { spec: Record<string, unknown> } = { spec: {} };
      if (input.displayName !== undefined) patch.spec.displayName = input.displayName;
      if (input.description !== undefined) patch.spec.description = input.description;
      if (input.needsPassword !== undefined) patch.spec.needsPassword = input.needsPassword;
      if (Object.keys(patch.spec).length === 0) {
        return { name: input.name, updated: false as const };
      }
      try {
        await ctx.k8sCustomObjects.patchClusterCustomObject(
          APPTEMPLATE_GROUP,
          APPTEMPLATE_VERSION,
          APPTEMPLATE_PLURAL,
          input.name,
          patch,
          undefined,
          undefined,
          undefined,
          { headers: { "Content-Type": "application/merge-patch+json" } },
        );
      } catch (err: any) {
        if (err?.body?.reason === "NotFound" || err?.statusCode === 404) {
          throw new TRPCError({ code: "NOT_FOUND", message: "AppTemplate not found" });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to update AppTemplate",
          cause: err,
        });
      }
      await prisma.auditLog.create({
        data: {
          userId,
          action: "template.update",
          resourceId: input.name,
          metadata: Object.fromEntries(Object.entries(patch.spec)) as never,
        },
      });
      return { name: input.name, updated: true as const };
    }),
});
