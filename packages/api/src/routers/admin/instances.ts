import prisma from "@devhub/db";
import z from "zod";

import { adminProcedure, router } from "../../index";
import {
  APPINSTANCE_PLURAL,
  ENVIRONMENT_GROUP,
  ENVIRONMENT_VERSION,
} from "../../k8s-constants";
import { writeAudit } from "../../lib/audit";
import { AUDIT_ACTIONS, AUDIT_PREFIX } from "../../lib/audit-actions";
import { isK8sNotFound, k8sErrorToTRPC } from "../../lib/k8s-errors";
import { k8sName } from "../../lib/k8s-names";
import { listAcrossEnvs, namespaceForEnv, type NamespacedCR } from "./_shared";

export const instancesRouter = router({
  // Every AppInstance across every dev env. Joined with envName so the UI
  // can drill back to the env detail. Pod readiness comes from the CR's
  // status.ready — no extra pod-level read.
  listAll: adminProcedure.query(async ({ ctx }) => {
    const items = await listAcrossEnvs(ctx, APPINSTANCE_PLURAL);
    return items.map((it) => ({
      envName: it.envName,
      name: it.metadata?.name ?? "",
      namespace: it.metadata?.namespace ?? "",
      templateRef: (it.spec as { templateRef?: string } | undefined)?.templateRef ?? "",
      phase: (it.status as { phase?: string } | undefined)?.phase ?? "",
      ready: !!(it.status as { ready?: boolean } | undefined)?.ready,
      url: (it.status as { url?: string } | undefined)?.url ?? "",
      createdAt: it.metadata?.creationTimestamp ?? "",
    }));
  }),

  // Detail view — the full CR plus a small audit slice scoped to this
  // resource. Env name is required so admin doesn't need to know the
  // namespace; we map it via namespaceForEnv internally.
  getByEnv: adminProcedure
    .input(z.object({ envName: k8sName("envName"), name: k8sName() }))
    .query(async ({ ctx, input }) => {
      const ns = namespaceForEnv(input.envName);
      let cr: NamespacedCR;
      try {
        const { body } = await ctx.k8sCustomObjects.getNamespacedCustomObject(
          ENVIRONMENT_GROUP, ENVIRONMENT_VERSION, ns, APPINSTANCE_PLURAL, input.name,
        );
        cr = body as NamespacedCR;
      } catch (err) {
        throw k8sErrorToTRPC(err, {
          fallback: "Failed to read AppInstance",
          notFoundMessage: "AppInstance not found in this environment",
        });
      }

      const recentAudit = await prisma.auditLog.findMany({
        where: { resourceId: input.name, action: { startsWith: AUDIT_PREFIX.instance } },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: { id: true, userId: true, action: true, createdAt: true },
      });

      const spec = (cr.spec ?? {}) as {
        templateRef?: string;
        storage?: string;
        envOverrides?: Array<{ name: string; value: string }>;
      };
      const status = (cr.status ?? {}) as {
        phase?: string;
        ready?: boolean;
        url?: string;
        credentialsSecret?: string;
        observedGeneration?: number;
        conditions?: Array<{ type: string; status: string; reason?: string; message?: string; lastTransitionTime?: string }>;
      };
      return {
        envName: input.envName,
        namespace: ns,
        name: cr.metadata?.name ?? input.name,
        createdAt: cr.metadata?.creationTimestamp ?? "",
        annotations: cr.metadata?.annotations ?? {},
        spec: {
          templateRef: spec.templateRef ?? "",
          storage: spec.storage ?? "",
          envOverrides: spec.envOverrides ?? [],
        },
        status: {
          phase: status.phase ?? "",
          ready: !!status.ready,
          url: status.url ?? "",
          credentialsSecret: status.credentialsSecret ?? "",
          observedGeneration: status.observedGeneration ?? null,
          conditions: status.conditions ?? [],
        },
        recentAudit,
      };
    }),

  delete: adminProcedure
    .input(z.object({ envName: k8sName("envName"), name: k8sName() }))
    .mutation(async ({ ctx, input }) => {
      const ns = namespaceForEnv(input.envName);
      try {
        await ctx.k8sCustomObjects.deleteNamespacedCustomObject(
          ENVIRONMENT_GROUP, ENVIRONMENT_VERSION, ns, APPINSTANCE_PLURAL, input.name,
        );
      } catch (err) {
        if (!isK8sNotFound(err)) {
          throw k8sErrorToTRPC(err, { fallback: "Failed to delete AppInstance" });
        }
      }
      await writeAudit({
        userId: ctx.session.user.id,
        action: AUDIT_ACTIONS.adminInstanceDelete,
        resourceId: input.name,
        metadata: { envName: input.envName },
      });
      return { deleted: input.name };
    }),
});
