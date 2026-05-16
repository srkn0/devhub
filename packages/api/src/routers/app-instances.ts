import prisma from "@devhub/db";
import { TRPCError } from "@trpc/server";
import z from "zod";

import { protectedProcedure, router } from "../index";
import {
  APPINSTANCE_GROUP,
  APPINSTANCE_PLURAL,
  APPINSTANCE_VERSION,
  APPTEMPLATE_GROUP,
  APPTEMPLATE_PLURAL,
  APPTEMPLATE_VERSION,
} from "../k8s-constants";
import { readObjectEvents } from "../lib/k8s-events";
import { formatBytes, formatCpuMilli, readPodMetrics } from "../lib/k8s-metrics";
import { listPodsForObject } from "../lib/k8s-pods";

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
  metadata: { name: string; namespace: string; creationTimestamp: string };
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

async function getActiveNamespace(
  activeOrganizationId: string | null | undefined,
): Promise<string> {
  const orgId = activeOrganizationId ?? null;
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
    );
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
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Failed to list AppInstances",
        cause: err,
      });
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
    } catch {
      // If we can't list templates, fall through with an empty map —
      // connectionURL will still resolve from credentials secrets.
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

  create: protectedProcedure
    .input(
      z.object({
        name: z.string().regex(/^[a-z0-9-]+$/, "lowercase alphanumeric and hyphens only"),
        templateRef: z.string(),
        storage: z.string().optional(),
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
      const namespace = await getActiveNamespace(
        (ctx.session.session as any).activeOrganizationId,
      );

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

      try {
        await ctx.k8sCustomObjects.createNamespacedCustomObject(
          APPINSTANCE_GROUP,
          APPINSTANCE_VERSION,
          namespace,
          APPINSTANCE_PLURAL,
          body,
        );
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
      await prisma.auditLog.create({
        data: {
          userId: ctx.session.user.id,
          action: "instance.create",
          resourceId: input.name,
          metadata: {
            envName: namespace.replace(/^devhub-/, ""),
            templateRef: input.templateRef,
            ...(input.envOverrides && input.envOverrides.length > 0
              ? { envOverrideCount: input.envOverrides.length }
              : {}),
          },
        },
      });
      return { name: input.name, namespace };
    }),

  delete: protectedProcedure
    .input(z.object({ name: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const namespace = await getActiveNamespace(
        (ctx.session.session as any).activeOrganizationId,
      );
      try {
        await ctx.k8sCustomObjects.deleteNamespacedCustomObject(
          APPINSTANCE_GROUP,
          APPINSTANCE_VERSION,
          namespace,
          APPINSTANCE_PLURAL,
          input.name,
        );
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
      await prisma.auditLog.create({
        data: {
          userId: ctx.session.user.id,
          action: "instance.delete",
          resourceId: input.name,
          metadata: { envName: namespace.replace(/^devhub-/, "") },
        },
      });
      return { name: input.name };
    }),

  getCredentials: protectedProcedure
    .input(z.object({ name: z.string() }))
    .query(async ({ ctx, input }) => {
      const namespace = await getActiveNamespace(
        (ctx.session.session as any).activeOrganizationId,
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
        if (err?.body?.reason === "Forbidden") {
          throw new TRPCError({
            code: "FORBIDDEN",
            message: err?.body?.message ?? "Not allowed to read credentials secret",
          });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to fetch credentials",
          cause: err,
        });
      }
    }),

  get: protectedProcedure
    .input(z.object({ name: z.string() }))
    .query(async ({ ctx, input }) => {
      const namespace = await getActiveNamespace(
        (ctx.session.session as any).activeOrganizationId,
      );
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
      } catch (err: any) {
        if (err?.body?.reason === "NotFound" || err?.statusCode === 404) {
          throw new TRPCError({ code: "NOT_FOUND", message: "AppInstance not found" });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to read AppInstance",
          cause: err,
        });
      }
    }),

  events: protectedProcedure
    .input(z.object({ name: z.string() }))
    .query(async ({ ctx, input }) => {
      const namespace = await getActiveNamespace(
        (ctx.session.session as any).activeOrganizationId,
      );
      return readObjectEvents(ctx, namespace, input.name);
    }),

  pods: protectedProcedure
    .input(z.object({ name: z.string() }))
    .query(async ({ ctx, input }) => {
      const namespace = await getActiveNamespace(
        (ctx.session.session as any).activeOrganizationId,
      );
      return listPodsForObject(ctx, namespace, input.name);
    }),

  metrics: protectedProcedure
    .input(z.object({ name: z.string() }))
    .query(async ({ ctx, input }) => {
      const namespace = await getActiveNamespace(
        (ctx.session.session as any).activeOrganizationId,
      );
      const summary = await readPodMetrics(ctx, namespace, input.name);
      if (!summary) return null;
      return {
        cpu: formatCpuMilli(summary.cpuMilli),
        memory: formatBytes(summary.memoryBytes),
        cpuMilli: summary.cpuMilli,
        memoryBytes: summary.memoryBytes,
        podCount: summary.podCount,
      };
    }),

  restart: protectedProcedure
    .input(z.object({ name: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const namespace = await getActiveNamespace(
        (ctx.session.session as any).activeOrganizationId,
      );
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
            message: `Deployment "${input.name}" not found in this environment`,
          });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to restart instance",
          cause: err,
        });
      }
      await prisma.auditLog.create({
        data: {
          userId: ctx.session.user.id,
          action: "instance.restart",
          resourceId: input.name,
          metadata: { envName: namespace.replace(/^devhub-/, "") },
        },
      });
      return { name: input.name, restarted: true as const };
    }),
});
