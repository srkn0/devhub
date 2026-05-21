import prisma from "@devhub/db";
import z from "zod";

import { adminProcedure, router } from "../../index";
import {
  ENVIRONMENT_GROUP,
  ENVIRONMENT_VERSION,
  WORKSPACE_PLURAL,
} from "../../k8s-constants";
import { writeAudit } from "../../lib/audit";
import { AUDIT_ACTIONS, AUDIT_PREFIX } from "../../lib/audit-actions";
import { isK8sNotFound, k8sErrorToTRPC } from "../../lib/k8s-errors";
import { k8sName } from "../../lib/k8s-names";
import { listAcrossEnvs, namespaceForEnv, type NamespacedCR } from "./_shared";

export const workspacesRouter = router({
  listAll: adminProcedure.query(async ({ ctx }) => {
    const items = await listAcrossEnvs(ctx, WORKSPACE_PLURAL);
    return items.map((it) => ({
      envName: it.envName,
      name: it.metadata?.name ?? "",
      namespace: it.metadata?.namespace ?? "",
      phase: (it.status as { phase?: string } | undefined)?.phase ?? "",
      ready: !!(it.status as { ready?: boolean } | undefined)?.ready,
      url: (it.status as { url?: string } | undefined)?.url ?? "",
      createdAt: it.metadata?.creationTimestamp ?? "",
    }));
  }),

  getByEnv: adminProcedure
    .input(z.object({ envName: k8sName("envName"), name: k8sName() }))
    .query(async ({ ctx, input }) => {
      const ns = namespaceForEnv(input.envName);
      let cr: NamespacedCR;
      try {
        const { body } = await ctx.k8sCustomObjects.getNamespacedCustomObject(
          ENVIRONMENT_GROUP, ENVIRONMENT_VERSION, ns, WORKSPACE_PLURAL, input.name,
        );
        cr = body as NamespacedCR;
      } catch (err) {
        throw k8sErrorToTRPC(err, {
          fallback: "Failed to read Workspace",
          notFoundMessage: "Workspace not found in this environment",
        });
      }

      const recentAudit = await prisma.auditLog.findMany({
        where: { resourceId: input.name, action: { startsWith: AUDIT_PREFIX.workspace } },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: { id: true, userId: true, action: true, createdAt: true },
      });

      const spec = (cr.spec ?? {}) as {
        repositories?: Array<{ url: string }>;
        resources?: { cpu?: string; memory?: string };
        sshKeySecretRef?: { name?: string };
      };
      const status = (cr.status ?? {}) as {
        phase?: string;
        ready?: boolean;
        url?: string;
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
          repositories: spec.repositories ?? [],
          resources: spec.resources ?? {},
          sshKeySecretRef: spec.sshKeySecretRef?.name ?? "",
        },
        status: {
          phase: status.phase ?? "",
          ready: !!status.ready,
          url: status.url ?? "",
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
          ENVIRONMENT_GROUP, ENVIRONMENT_VERSION, ns, WORKSPACE_PLURAL, input.name,
        );
      } catch (err) {
        if (!isK8sNotFound(err)) {
          throw k8sErrorToTRPC(err, { fallback: "Failed to delete Workspace" });
        }
      }
      await writeAudit({
        userId: ctx.session.user.id,
        action: AUDIT_ACTIONS.adminWorkspaceDelete,
        resourceId: input.name,
        metadata: { envName: input.envName },
      });
      return { deleted: input.name };
    }),
});
