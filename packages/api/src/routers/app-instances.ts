import prisma from "@devhub/db";
import { TRPCError } from "@trpc/server";
import z from "zod";

import { router } from "../index";
import {
  APPINSTANCE_GROUP,
  APPINSTANCE_PLURAL,
  APPINSTANCE_VERSION,
  APPTEMPLATE_GROUP,
  APPTEMPLATE_PLURAL,
  APPTEMPLATE_VERSION,
} from "../k8s-constants";
import { writeAudit } from "../lib/audit";
import { AUDIT_ACTIONS } from "../lib/audit-actions";
import { readObjectEvents } from "../lib/k8s-events";
import { k8sErrorToTRPC } from "../lib/k8s-errors";
import { formatBytes, formatCpuMilli, readPodMetrics } from "../lib/k8s-metrics";
import { k8sName } from "../lib/k8s-names";
import { listPodsForObject } from "../lib/k8s-pods";
import { appInstancePodSelector } from "../lib/k8s-selectors";
import { enforceQuota, namespaceLockKey, tenantProcedure } from "../lib/tenancy";

// Cluster-internal URLs for password-less builtin presets. Password-bearing
// presets ship a ready-made *_URL/*_ENDPOINT key in their credentials secret,
// so we read that instead.
const PASSWORDLESS_PRESET_URL: Record<string, (name: string, ns: string) => string> = {
  redis: (n, ns) => `redis://${n}.${ns}.svc.cluster.local:6379`,
  nats: (n, ns) => `nats://${n}.${ns}.svc.cluster.local:4222`,
  elasticsearch: (n, ns) => `http://${n}.${ns}.svc.cluster.local:9200`,
};

// Keys in a credentials secret that carry a complete connection string,
// in preferred order.
const CONNECTION_KEYS = [
  "DATABASE_URL",
  "MONGODB_URL",
  "RABBITMQ_URL",
  "MINIO_ENDPOINT",
];

function pickConnectionURL(data: Record<string, string>): string {
  for (const key of CONNECTION_KEYS) {
    if (data[key]) return data[key];
  }
  for (const [k, v] of Object.entries(data)) {
    if (v && (k.endsWith("_URL") || k.endsWith("_ENDPOINT"))) return v;
  }
  return "";
}

interface AppTemplateListItem {
  metadata: { name: string };
  spec: { source: { builtin?: { preset: string } } };
}

interface AppInstanceObject {
  metadata: {
    name: string;
    namespace: string;
    creationTimestamp: string;
    resourceVersion?: string;
    deletionTimestamp?: string;
  };
  spec: {
    templateRef: string;
    storage?: string;
    envOverrides?: { name: string; value: string }[];
  };
  status?: {
    phase?: string;
    ready?: boolean;
    credentialsSecret?: string;
    url?: string;
    conditions?: Array<{ type: string; status: string; message?: string }>;
  };
}

interface AppInstanceList {
  items: AppInstanceObject[];
}

// builtin + custom workloads are operator-built, so envOverrides land directly
// on the container. Helm charts and raw manifests are opaque to the operator —
// envOverrides on those instances would be written to the spec and then
// silently ignored, so reject them rather than persist a dead field. Mirrors
// the web UI's `supportsOverrides` / `envEditable` gating.
function sourceAcceptsEnvOverrides(source: {
  helm?: unknown;
  manifest?: unknown;
}): boolean {
  return !source.helm && !source.manifest;
}

export const appInstancesRouter = router({
  list: tenantProcedure.query(async ({ ctx }) => {
    const namespace = ctx.namespace;
    let items: AppInstanceObject[];
    try {
      const { body } = await ctx.k8sCustomObjects.listNamespacedCustomObject(
        APPINSTANCE_GROUP,
        APPINSTANCE_VERSION,
        namespace,
        APPINSTANCE_PLURAL,
      );
      items = (body as unknown as AppInstanceList).items;
    } catch (err) {
      throw k8sErrorToTRPC(err, { fallback: "Failed to list AppInstances" });
    }

    // Resolve templateRef → preset once per request (cluster-scoped).
    const templatePreset = new Map<string, string>();
    try {
      const { body } = await ctx.k8sCustomObjects.listClusterCustomObject(
        APPTEMPLATE_GROUP,
        APPTEMPLATE_VERSION,
        APPTEMPLATE_PLURAL,
      );
      const tlist = body as unknown as { items: AppTemplateListItem[] };
      for (const t of tlist.items) {
        const preset = t.spec.source.builtin?.preset;
        if (preset) templatePreset.set(t.metadata.name, preset);
      }
    } catch (err) {
      // If we can't list templates, fall through with an empty map —
      // connectionURL will still resolve from credentials secrets. Log
      // so an underlying RBAC drift surfaces in operator logs instead
      // of just becoming silently degraded UX.
      console.error("[app-instances] list AppTemplates failed", {
        namespace,
        err: (err as Error).message,
      });
    }

    // Read credentials secrets in parallel for instances that have one.
    const secretReads = items.map(async (i) => {
      const secretName = i.status?.credentialsSecret;
      if (!secretName) return null;
      try {
        const { body } = await ctx.k8sCoreV1.readNamespacedSecret(
          secretName,
          namespace,
        );
        const secret = body as { data?: Record<string, string> };
        if (!secret.data) return null;
        const decoded: Record<string, string> = {};
        for (const [k, v] of Object.entries(secret.data)) {
          decoded[k] = Buffer.from(v, "base64").toString("utf8");
        }
        return decoded;
      } catch {
        return null;
      }
    });
    const secrets = await Promise.all(secretReads);

    return items.map((i, idx) => {
      const data = secrets[idx];
      let connectionURL = data ? pickConnectionURL(data) : "";
      if (!connectionURL) {
        const preset = templatePreset.get(i.spec.templateRef);
        const builder = preset ? PASSWORDLESS_PRESET_URL[preset] : undefined;
        if (builder) connectionURL = builder(i.metadata.name, i.metadata.namespace);
      }
      return {
        name: i.metadata.name,
        namespace: i.metadata.namespace,
        templateRef: i.spec.templateRef,
        storage: i.spec.storage ?? "",
        phase: i.status?.phase ?? "Unknown",
        ready: i.status?.ready ?? false,
        credentialsSecret: i.status?.credentialsSecret ?? "",
        url: i.status?.url ?? "",
        connectionURL,
        createdAt: i.metadata.creationTimestamp,
      };
    });
  }),

  create: tenantProcedure
    .input(
      z.object({
        name: k8sName(),
        templateRef: k8sName("templateRef"),
        storage: z.string().max(32).optional(),
        envOverrides: z
          .array(
            z.object({
              name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "valid env var name"),
              value: z.string(),
            }),
          )
          .optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const namespace = ctx.namespace;

      // Read the template once: needed for the manifest single-instance guard
      // and to confirm the source type accepts per-instance env overrides.
      let templateSource: { custom?: unknown; helm?: unknown; manifest?: unknown };
      try {
        const { body } = await ctx.k8sCustomObjects.getClusterCustomObject(
          APPTEMPLATE_GROUP,
          APPTEMPLATE_VERSION,
          APPTEMPLATE_PLURAL,
          input.templateRef,
        );
        templateSource = (
          body as { spec: { source: typeof templateSource } }
        ).spec.source;
      } catch (err) {
        throw k8sErrorToTRPC(err, {
          fallback: "Failed to read AppTemplate",
          notFoundMessage: `Template "${input.templateRef}" not found`,
        });
      }

      // Env overrides only reach the workload for builtin/custom sources.
      // Reject them up front rather than persist a spec field the Helm/manifest
      // reconciler silently ignores.
      if (
        input.envOverrides &&
        input.envOverrides.length > 0 &&
        !sourceAcceptsEnvOverrides(templateSource)
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            `Template "${input.templateRef}" is Helm- or manifest-backed — ` +
            "per-instance environment overrides are not supported for those source types.",
        });
      }

      // Manifest templates bake fixed resource names into their inline YAML, so
      // a second instance from the same template in one namespace collides on
      // those names — the operator rejects it and the AppInstance sticks in a
      // failed state. Refuse the duplicate up front with a clear message.
      if (templateSource.manifest) {
        let items: AppInstanceObject[];
        try {
          const { body: listBody } = await ctx.k8sCustomObjects.listNamespacedCustomObject(
            APPINSTANCE_GROUP,
            APPINSTANCE_VERSION,
            namespace,
            APPINSTANCE_PLURAL,
          );
          items = (listBody as unknown as AppInstanceList).items;
        } catch (err) {
          throw k8sErrorToTRPC(err, { fallback: "Failed to list AppInstances" });
        }
        // Skip instances mid-deletion: a terminating one is not a real
        // collision, and blocking on it would wrongly reject an immediate
        // delete-then-redeploy.
        const existing = items.find(
          (i) =>
            i.spec.templateRef === input.templateRef &&
            !i.metadata.deletionTimestamp,
        );
        if (existing) {
          throw new TRPCError({
            code: "CONFLICT",
            message:
              `Manifest template "${input.templateRef}" is already deployed as "${existing.metadata.name}" in this environment. ` +
              "Manifest templates use fixed resource names, so only one instance per environment is supported — delete the existing one first.",
          });
        }
      }

      const body = {
        apiVersion: `${APPINSTANCE_GROUP}/${APPINSTANCE_VERSION}`,
        kind: "AppInstance",
        metadata: { name: input.name, namespace },
        spec: {
          templateRef: input.templateRef,
          ...(input.storage ? { storage: input.storage } : {}),
          ...(input.envOverrides && input.envOverrides.length > 0
            ? { envOverrides: input.envOverrides }
            : {}),
        },
      };

      // Quota check + K8s create run inside one Postgres transaction holding a
      // namespace-scoped advisory lock. Without the lock, two concurrent
      // creates both LIST below the cap and both create — a TOCTOU quota
      // bypass. pg_advisory_xact_lock auto-releases at transaction end, so it
      // is held across the LIST (inside enforceQuota) and the create. This
      // pins a DB connection across a K8s call — acceptable on this
      // low-frequency, human-driven path.
      try {
        await prisma.$transaction(async (tx) => {
          // $executeRaw, not $queryRaw: pg_advisory_xact_lock returns SQL
          // `void`, and Prisma's pg driver adapter throws
          // UnsupportedNativeDataType when it tries to deserialize a void
          // result column. $executeRaw only reports the row count, so the
          // void column is never type-mapped.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${namespaceLockKey(namespace)})`;
          await enforceQuota(ctx.k8sCustomObjects, ctx.env, namespace, "appInstance");
          await ctx.k8sCustomObjects.createNamespacedCustomObject(
            APPINSTANCE_GROUP,
            APPINSTANCE_VERSION,
            namespace,
            APPINSTANCE_PLURAL,
            body,
          );
        });
      } catch (err) {
        // enforceQuota already throws a well-formed TRPCError; only raw K8s
        // errors from the create need mapping.
        if (err instanceof TRPCError) throw err;
        throw k8sErrorToTRPC(err, {
          fallback: "Failed to create AppInstance",
          alreadyExistsMessage: `AppInstance "${input.name}" already exists`,
        });
      }
      await writeAudit({
        userId: ctx.session.user.id,
        organizationId: ctx.env.orgId,
        action: AUDIT_ACTIONS.instanceCreate,
        resourceId: input.name,
        metadata: {
          envName: ctx.env.envName,
          templateRef: input.templateRef,
          ...(input.envOverrides && input.envOverrides.length > 0
            ? { envOverrideCount: input.envOverrides.length }
            : {}),
        },
      });
      return { name: input.name, namespace };
    }),

  // Edits environment overrides only. templateRef and storage are immutable
  // post-deploy (storage because a live PVC cannot shrink and only grows when
  // the StorageClass allows it) — they are carried over from the stored CR.
  update: tenantProcedure
    .input(
      z.object({
        name: k8sName(),
        envOverrides: z
          .array(
            z.object({
              name: z
                .string()
                .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "valid env var name"),
              value: z.string().max(8192),
            }),
          )
          .max(64),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const namespace = ctx.namespace;

      // Read the instance for its resourceVersion (optimistic concurrency) and
      // its immutable fields (templateRef, storage).
      let current: AppInstanceObject;
      try {
        const { body } = await ctx.k8sCustomObjects.getNamespacedCustomObject(
          APPINSTANCE_GROUP,
          APPINSTANCE_VERSION,
          namespace,
          APPINSTANCE_PLURAL,
          input.name,
        );
        current = body as unknown as AppInstanceObject;
      } catch (err) {
        throw k8sErrorToTRPC(err, {
          fallback: "Failed to read AppInstance",
          notFoundMessage: "AppInstance not found",
        });
      }

      // appInstance.update edits env overrides only, which the operator applies
      // for builtin/custom sources. Fetch the template and reject the call for
      // Helm/manifest instances rather than patch a field their reconciler
      // ignores — keeps the API contract in step with the UI gating.
      let templateSource: { helm?: unknown; manifest?: unknown };
      try {
        const { body } = await ctx.k8sCustomObjects.getClusterCustomObject(
          APPTEMPLATE_GROUP,
          APPTEMPLATE_VERSION,
          APPTEMPLATE_PLURAL,
          current.spec.templateRef,
        );
        templateSource = (
          body as { spec: { source: typeof templateSource } }
        ).spec.source;
      } catch (err) {
        throw k8sErrorToTRPC(err, {
          fallback: "Failed to read AppTemplate",
          notFoundMessage: `Template "${current.spec.templateRef}" not found`,
        });
      }
      if (!sourceAcceptsEnvOverrides(templateSource)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            `Instance "${input.name}" is Helm- or manifest-backed — ` +
            "per-instance environment overrides are not supported for those source types.",
        });
      }

      // Whole-spec replacement, carrying templateRef + storage over unchanged.
      // `/spec` always exists and the operator only writes `status`, so this is
      // safe and avoids the JSON Patch "op fails on an absent path" pitfall.
      // The leading `test` op fails-fast (409) on a concurrent edit.
      const newSpec: Record<string, unknown> = {
        templateRef: current.spec.templateRef,
        ...(current.spec.storage ? { storage: current.spec.storage } : {}),
        ...(input.envOverrides.length > 0
          ? { envOverrides: input.envOverrides }
          : {}),
      };
      const jsonPatch = [
        {
          op: "test",
          path: "/metadata/resourceVersion",
          value: current.metadata.resourceVersion,
        },
        { op: "replace", path: "/spec", value: newSpec },
      ];

      try {
        await ctx.k8sCustomObjects.patchNamespacedCustomObject(
          APPINSTANCE_GROUP,
          APPINSTANCE_VERSION,
          namespace,
          APPINSTANCE_PLURAL,
          input.name,
          jsonPatch,
          undefined,
          undefined,
          undefined,
          { headers: { "Content-Type": "application/json-patch+json" } },
        );
      } catch (err) {
        throw k8sErrorToTRPC(err, {
          fallback: "Failed to update AppInstance",
          notFoundMessage: "AppInstance not found",
          alreadyExistsMessage:
            "AppInstance was modified concurrently — reload and try again",
        });
      }
      await writeAudit({
        userId: ctx.session.user.id,
        organizationId: ctx.env.orgId,
        action: AUDIT_ACTIONS.instanceUpdate,
        resourceId: input.name,
        metadata: {
          envName: ctx.env.envName,
          envOverrideCount: input.envOverrides.length,
        },
      });
      return { name: input.name };
    }),

  delete: tenantProcedure
    .input(z.object({ name: k8sName() }))
    .mutation(async ({ ctx, input }) => {
      const namespace = ctx.namespace;
      try {
        await ctx.k8sCustomObjects.deleteNamespacedCustomObject(
          APPINSTANCE_GROUP,
          APPINSTANCE_VERSION,
          namespace,
          APPINSTANCE_PLURAL,
          input.name,
        );
      } catch (err) {
        throw k8sErrorToTRPC(err, {
          fallback: "Failed to delete AppInstance",
          notFoundMessage: "AppInstance not found",
        });
      }
      await writeAudit({
        userId: ctx.session.user.id,
        organizationId: ctx.env.orgId,
        action: AUDIT_ACTIONS.instanceDelete,
        resourceId: input.name,
        metadata: { envName: ctx.env.envName },
      });
      return { name: input.name };
    }),

  getCredentials: tenantProcedure
    .input(z.object({ name: k8sName() }))
    .query(async ({ ctx, input }) => {
      const namespace = ctx.namespace;

      // Verify the AppInstance exists in the caller's namespace before
      // attempting any secret read. Without this check, an authenticated
      // caller could probe for `<arbitrary-name>-credentials` secrets they
      // don't own by guessing names — the namespace scoping alone isn't
      // enough because the secret name is user-controlled.
      let instance: AppInstanceObject;
      try {
        const { body } = await ctx.k8sCustomObjects.getNamespacedCustomObject(
          APPINSTANCE_GROUP,
          APPINSTANCE_VERSION,
          namespace,
          APPINSTANCE_PLURAL,
          input.name,
        );
        instance = body as unknown as AppInstanceObject;
      } catch (err) {
        throw k8sErrorToTRPC(err, {
          fallback: "Failed to read AppInstance",
          notFoundMessage: "AppInstance not found",
        });
      }

      // Prefer the secret name from the CR's status field (set by the
      // operator). Fall back to the conventional `<name>-credentials`
      // pattern only when the status field is absent (e.g. the instance
      // is still provisioning).
      const secretName =
        instance.status?.credentialsSecret ?? `${input.name}-credentials`;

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
        // Decode keys matching the connection-string conventions used by the
        // builtin presets (UPPER_SNAKE_CASE) from base64 to utf8. A
        // user-defined secret could hold binary blobs (TLS certs, gRPC
        // tokens) whose utf8 decoding is garbage, so anything else is
        // surfaced as raw base64. The `encoding` field tells the client
        // which form each value is in instead of leaving it to guess.
        const credentials = Object.entries(secret.data).map(([key, raw]) => {
          if (/^[A-Z][A-Z0-9_]*$/.test(key)) {
            return {
              key,
              value: Buffer.from(raw, "base64").toString("utf8"),
              encoding: "utf8" as const,
            };
          }
          return { key, value: raw, encoding: "base64" as const };
        });
        // Audit the credential read: this is the highest-sensitivity read in
        // the API (it returns decoded secret material), so a successful access
        // is recorded the same way instance.logs.read is.
        await writeAudit({
          userId: ctx.session.user.id,
          organizationId: ctx.env.orgId,
          action: AUDIT_ACTIONS.instanceCredentialsRead,
          resourceId: input.name,
          metadata: { envName: ctx.env.envName },
        });
        return credentials;
      } catch (err) {
        if (err instanceof TRPCError) throw err;
        throw k8sErrorToTRPC(err, {
          fallback: "Failed to fetch credentials",
          notFoundMessage: "No credentials found for this instance",
        });
      }
    }),

  get: tenantProcedure
    .input(z.object({ name: k8sName() }))
    .query(async ({ ctx, input }) => {
      const namespace = ctx.namespace;
      try {
        const { body } = await ctx.k8sCustomObjects.getNamespacedCustomObject(
          APPINSTANCE_GROUP,
          APPINSTANCE_VERSION,
          namespace,
          APPINSTANCE_PLURAL,
          input.name,
        );
        const obj = body as unknown as AppInstanceObject;
        return {
          name: obj.metadata.name,
          namespace: obj.metadata.namespace,
          templateRef: obj.spec.templateRef,
          storage: obj.spec.storage ?? "",
          envOverrides: obj.spec.envOverrides ?? [],
          phase: obj.status?.phase ?? "Unknown",
          ready: obj.status?.ready ?? false,
          credentialsSecret: obj.status?.credentialsSecret ?? "",
          url: obj.status?.url ?? "",
          conditions: obj.status?.conditions ?? [],
          createdAt: obj.metadata.creationTimestamp,
        };
      } catch (err) {
        throw k8sErrorToTRPC(err, {
          fallback: "Failed to read AppInstance",
          notFoundMessage: "AppInstance not found",
        });
      }
    }),

  events: tenantProcedure
    .input(z.object({ name: k8sName() }))
    .query(async ({ ctx, input }) => {
      return readObjectEvents(ctx, ctx.namespace, input.name, appInstancePodSelector(input.name));
    }),

  pods: tenantProcedure
    .input(z.object({ name: k8sName() }))
    .query(async ({ ctx, input }) => {
      return listPodsForObject(ctx, ctx.namespace, input.name, appInstancePodSelector(input.name));
    }),

  metrics: tenantProcedure
    .input(z.object({ name: k8sName() }))
    .query(async ({ ctx, input }) => {
      const summary = await readPodMetrics(ctx, ctx.namespace, input.name, appInstancePodSelector(input.name));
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
      // builtin / custom instances ship a Deployment named exactly after the
      // AppInstance (see internal/templates/{builtin,custom}.go). Helm and
      // manifest instances can pick arbitrary workload names; the operator
      // doesn't bookkeep them, so we can't restart those generically.
      // Surface the NotFound with a hint instead of a generic 500.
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
          fallback: "Failed to restart instance",
          notFoundMessage:
            `No Deployment named "${input.name}" in this environment. ` +
            "Helm / manifest templates aren't supported by restart — recreate the instance instead.",
        });
      }
      await writeAudit({
        userId: ctx.session.user.id,
        organizationId: ctx.env.orgId,
        action: AUDIT_ACTIONS.instanceRestart,
        resourceId: input.name,
        metadata: { envName: ctx.env.envName },
      });
      return { name: input.name, restarted: true as const };
    }),
});
