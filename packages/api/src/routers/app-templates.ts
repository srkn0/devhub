import { TRPCError } from "@trpc/server";
import z from "zod";

import { adminProcedure, protectedProcedure, router } from "../index";
import {
  APPTEMPLATE_GROUP,
  APPTEMPLATE_PLURAL,
  APPTEMPLATE_VERSION,
} from "../k8s-constants";
import { writeAudit } from "../lib/audit";
import { k8sErrorToTRPC } from "../lib/k8s-errors";
import { k8sName } from "../lib/k8s-names";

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
    expose?: { httpPort?: number; path?: string; backendServiceName?: string };
    source: {
      builtin?: { preset: string };
      custom?: {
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

// Builtins that auto-expose an HTTP Web UI by default. Mirrors
// `operator/internal/templates/builtin.go` Presets.ExposeHttpPort — keep in
// sync when adding new presets.
const BUILTIN_PRESETS_WITH_WEB_UI = new Set([
  "nats",
  "rabbitmq",
  "elasticsearch",
  "minio",
]);

function isBuiltin(t: AppTemplateObject): boolean {
  return t.metadata.labels?.[BUILTIN_LABEL] === "true";
}

function createdBy(t: AppTemplateObject): string {
  return t.metadata.annotations?.[CREATED_BY_ANNOTATION] ?? "";
}

function exposesWebUi(t: AppTemplateObject): boolean {
  if (t.spec.expose?.httpPort) return true;
  const preset = t.spec.source.builtin?.preset;
  return !!preset && BUILTIN_PRESETS_WITH_WEB_UI.has(preset);
}

// Template mutations (create / update / delete) are admin-only — gated at the
// adminProcedure level, so no per-call ACL check is needed inside the handlers.

interface AppTemplateList {
  items: AppTemplateObject[];
}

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

// Auto-exposure declared by the template creator. The CRD's ExposeSpec
// allows backendServiceName at the type level; here we split it by source
// type because builtin + custom create exactly one Service named after
// the AppInstance (backendServiceName defaults to that), while helm /
// manifest may create Services with arbitrary names — so the field is
// required to disambiguate which one to route to.
const exposeCustomLike = z
  .object({
    httpPort: z.number().int().min(1).max(65535),
    path: z.string().max(2048).optional(),
  })
  .optional();

const exposeArbitraryBackend = z
  .object({
    httpPort: z.number().int().min(1).max(65535),
    path: z.string().max(2048).optional(),
    backendServiceName: k8sName("backendServiceName"),
  })
  .optional();

// Built-in templates are seeded by the operator on startup
// (apps/operator/cmd/seed.go) and intentionally not exposed as a manual
// create option — there is no use case for duplicating a seeded one.
const createInput = z.discriminatedUnion("sourceType", [
  z.object({
    ...commonFields,
    sourceType: z.literal("custom"),
    image: z.string().min(1, "Image is required").max(512),
    ports: z.array(z.object({ name: z.string().max(63), port: z.number().int().min(1).max(65535) })).max(16).optional(),
    env: z.array(z.object({ name: z.string().max(256), value: z.string().max(8192) })).max(64).optional(),
    storage: z.string().max(32).optional(),
    resources: z.object({ cpu: z.string().max(32).optional(), memory: z.string().max(32).optional() }).optional(),
    expose: exposeCustomLike,
  }),
  z.object({
    ...commonFields,
    sourceType: z.literal("helm"),
    // Accept http(s):// (classic index.yaml-backed repos) and oci://
    // (Helm 3 OCI registries). z.url() handles arbitrary schemes.
    repo: z.string().url("Must be a valid URL (http://, https://, or oci://)").max(2048),
    // Chart is optional for OCI when the full chart path is in the URL
    // (e.g. oci://ghcr.io/stefanprodan/charts/podinfo). Required for
    // classic repos because it's the lookup key into index.yaml.
    chart: z.string().max(256).optional(),
    version: z.string().max(64).optional(),
    values: z.string().max(64 * 1024).optional(),
    expose: exposeArbitraryBackend,
  }).refine(
    (s) => s.repo.startsWith("oci://") || (s.chart && s.chart.length > 0),
    { path: ["chart"], message: "Chart name is required for classic Helm repos (omit only for oci:// when the URL already includes the chart)" },
  ),
  z.object({
    ...commonFields,
    sourceType: z.literal("manifest"),
    inline: z.string().min(1, "Manifest YAML is required").max(256 * 1024),
    expose: exposeArbitraryBackend,
  }),
]);

function sourceTypeOf(src: AppTemplateObject["spec"]["source"]): string {
  if (src.builtin) return "builtin";
  if (src.custom) return "custom";
  if (src.helm) return "helm";
  if (src.manifest) return "manifest";
  return "unknown";
}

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
        image: t.spec.source.custom?.image ?? "",
        repo: t.spec.source.helm?.repo ?? "",
        chart: t.spec.source.helm?.chart ?? "",
        builtin: isBuiltin(t),
        createdBy: createdBy(t),
        exposesWebUi: exposesWebUi(t),
        createdAt: t.metadata.creationTimestamp,
        available:
          t.status?.conditions?.find((c) => c.type === "Ready")?.status === "True",
      }));
    } catch (err) {
      throw k8sErrorToTRPC(err, { fallback: "Failed to list AppTemplates" });
    }
  }),

  create: adminProcedure.input(createInput).mutation(async ({ ctx, input }) => {
    let source: Record<string, unknown>;

    if (input.sourceType === "custom") {
      source = {
        custom: {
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

    const body: {
      apiVersion: string;
      kind: string;
      metadata: { name: string; annotations: Record<string, string> };
      spec: {
        displayName: string;
        description?: string;
        needsPassword: boolean;
        source: Record<string, unknown>;
        expose?: { httpPort: number; path?: string; backendServiceName?: string };
      };
    } = {
      apiVersion: `${APPTEMPLATE_GROUP}/${APPTEMPLATE_VERSION}`,
      kind: "AppTemplate",
      metadata: {
        name: input.name,
        annotations: { [CREATED_BY_ANNOTATION]: ctx.session.user.id },
      },
      spec: {
        displayName: input.displayName,
        description: input.description,
        needsPassword: input.needsPassword ?? false,
        source,
      },
    };
    if (input.expose) {
      body.spec.expose = {
        httpPort: input.expose.httpPort,
        ...(input.expose.path ? { path: input.expose.path } : {}),
        ...("backendServiceName" in input.expose && input.expose.backendServiceName
          ? { backendServiceName: input.expose.backendServiceName }
          : {}),
      };
    }

    try {
      await ctx.k8sCustomObjects.createClusterCustomObject(
        APPTEMPLATE_GROUP, APPTEMPLATE_VERSION, APPTEMPLATE_PLURAL, body,
      );
    } catch (err) {
      throw k8sErrorToTRPC(err, {
        fallback: "Failed to create AppTemplate",
        alreadyExistsMessage: `AppTemplate "${input.name}" already exists`,
      });
    }
    await writeAudit({
      userId: ctx.session.user.id,
      action: "template.create",
      resourceId: input.name,
      metadata: {
        sourceType: input.sourceType,
        ...(input.expose ? { exposed: true, httpPort: input.expose.httpPort } : {}),
      },
    });
    return { name: input.name };
  }),

  delete: adminProcedure.input(z.object({ name: z.string() })).mutation(async ({ ctx, input }) => {
    const userId = ctx.session.user.id;

    // Built-in templates are seeded by the operator (cmd/seed.go) on every
    // startup. Deleting one through the API just makes it reappear on the
    // next reconcile of the seed runnable — but in the window between, an
    // AppInstance create would 404 on the template. Refuse the mutation.
    try {
      const { body } = await ctx.k8sCustomObjects.getClusterCustomObject(
        APPTEMPLATE_GROUP, APPTEMPLATE_VERSION, APPTEMPLATE_PLURAL, input.name,
      );
      if (isBuiltin(body as AppTemplateObject)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            `"${input.name}" is a built-in template managed by the operator and cannot be deleted. ` +
            "If you want to remove a preset from the catalogue, edit internal/seed/builtin_templates.go in the operator.",
        });
      }
    } catch (err) {
      if (err instanceof TRPCError) throw err;
      // GET failure is benign here — the delete below will surface the
      // real error in the right shape (NotFound, permission, etc.).
    }

    try {
      await ctx.k8sCustomObjects.deleteClusterCustomObject(
        APPTEMPLATE_GROUP, APPTEMPLATE_VERSION, APPTEMPLATE_PLURAL, input.name,
      );
    } catch (err) {
      throw k8sErrorToTRPC(err, {
        fallback: "Failed to delete AppTemplate",
        notFoundMessage: "AppTemplate not found",
      });
    }
    await writeAudit({
      userId,
      action: "template.delete",
      resourceId: input.name,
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
          custom: t.spec.source.custom ?? null,
          helm: t.spec.source.helm ?? null,
          manifest: t.spec.source.manifest ?? null,
          expose: t.spec.expose ?? null,
          builtin: isBuiltin(t),
          createdBy: createdBy(t),
          exposesWebUi: exposesWebUi(t),
          createdAt: t.metadata.creationTimestamp,
          conditions: t.status?.conditions ?? [],
          available:
            t.status?.conditions?.find((c) => c.type === "Ready")?.status === "True",
        };
      } catch (err) {
        throw k8sErrorToTRPC(err, {
          fallback: "Failed to read AppTemplate",
          notFoundMessage: "AppTemplate not found",
        });
      }
    }),

  update: adminProcedure
    .input(
      z.object({
        name: z.string(),
        displayName: z.string().min(1).optional(),
        description: z.string().optional(),
        needsPassword: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.session.user.id;
      const ops: Array<{ op: string; path: string; value: unknown }> = [];
      if (input.displayName !== undefined) ops.push({ op: "add", path: "/spec/displayName", value: input.displayName });
      if (input.description !== undefined) ops.push({ op: "add", path: "/spec/description", value: input.description });
      if (input.needsPassword !== undefined) ops.push({ op: "add", path: "/spec/needsPassword", value: input.needsPassword });
      if (ops.length === 0) {
        return { name: input.name, updated: false as const };
      }

      // Optimistic concurrency: fetch current resourceVersion, prepend a
      // JSON Patch `test` op that fails-fast (409 Conflict) if anyone else
      // mutated the template between our read and write. Surfaces as a
      // TRPCError code: CONFLICT — the UI should reload the form rather
      // than silently overwrite a concurrent admin edit.
      let resourceVersion: string;
      try {
        const { body: current } = await ctx.k8sCustomObjects.getClusterCustomObject(
          APPTEMPLATE_GROUP,
          APPTEMPLATE_VERSION,
          APPTEMPLATE_PLURAL,
          input.name,
        );
        resourceVersion = (current as { metadata: { resourceVersion: string } }).metadata.resourceVersion;
      } catch (err) {
        throw k8sErrorToTRPC(err, {
          fallback: "Failed to read AppTemplate",
          notFoundMessage: "AppTemplate not found",
        });
      }

      const jsonPatch = [
        { op: "test", path: "/metadata/resourceVersion", value: resourceVersion },
        ...ops,
      ];

      try {
        await ctx.k8sCustomObjects.patchClusterCustomObject(
          APPTEMPLATE_GROUP,
          APPTEMPLATE_VERSION,
          APPTEMPLATE_PLURAL,
          input.name,
          jsonPatch,
          undefined,
          undefined,
          undefined,
          { headers: { "Content-Type": "application/json-patch+json" } },
        );
      } catch (err) {
        throw k8sErrorToTRPC(err, {
          fallback: "Failed to update AppTemplate",
          notFoundMessage: "AppTemplate not found",
          alreadyExistsMessage: "AppTemplate was modified concurrently — reload and try again",
        });
      }
      await writeAudit({
        userId,
        action: "template.update",
        resourceId: input.name,
        metadata: Object.fromEntries(ops.map((o) => [o.path.replace("/spec/", ""), o.value])),
      });
      return { name: input.name, updated: true as const };
    }),
});
