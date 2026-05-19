import prisma from "@devhub/db";

import { adminProcedure, router } from "../../index";
import {
  APPINSTANCE_PLURAL,
  ENVIRONMENT_GROUP,
  ENVIRONMENT_PLURAL,
  ENVIRONMENT_VERSION,
  WORKSPACE_PLURAL,
} from "../../k8s-constants";
import { countCRItems } from "./_shared";

export const overviewRouter = router({
  // Counts surfaced on /admin. Fans out — DB queries in parallel with the
  // three CR LIST calls. Each branch is independently fallible so a missing
  // K8s permission doesn't blank the whole dashboard.
  stats: adminProcedure.query(async ({ ctx }) => {
    async function safeCRCount(plural: string): Promise<number | null> {
      try {
        const { body } = await ctx.k8sCustomObjects.listClusterCustomObject(
          ENVIRONMENT_GROUP, ENVIRONMENT_VERSION, plural,
        );
        return countCRItems(body);
      } catch (err) {
        console.error("[admin.overview.stats] CR count failed", {
          plural,
          err: (err as Error).message,
        });
        return null;
      }
    }
    const [userCount, envCount, envCRCount, appinstanceCount, workspaceCount, recentEvents] = await Promise.all([
      prisma.user.count(),
      prisma.environment.count(),
      safeCRCount(ENVIRONMENT_PLURAL),
      safeCRCount(APPINSTANCE_PLURAL),
      safeCRCount(WORKSPACE_PLURAL),
      prisma.auditLog.findMany({
        orderBy: { createdAt: "desc" },
        take: 12,
        select: {
          id: true,
          userId: true,
          action: true,
          resourceId: true,
          organizationId: true,
          createdAt: true,
        },
      }),
    ]);
    return {
      users: userCount,
      environments: envCount,
      environmentsCR: envCRCount,
      appInstances: appinstanceCount,
      workspaces: workspaceCount,
      recentAudit: recentEvents,
    };
  }),
});
