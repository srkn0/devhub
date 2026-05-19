import prisma from "@devhub/db";
import { TRPCError } from "@trpc/server";
import z from "zod";

import { adminProcedure, router } from "../../index";
import {
  APPINSTANCE_PLURAL,
  ENVIRONMENT_GROUP,
  ENVIRONMENT_PLURAL,
  ENVIRONMENT_VERSION,
  WORKSPACE_PLURAL,
} from "../../k8s-constants";
import { writeAudit } from "../../lib/audit";
import { isK8sNotFound } from "../../lib/k8s-errors";
import { k8sName } from "../../lib/k8s-names";

export const environmentsRouter = router({
  // Cluster-wide environment list (every org, every member). Cross-references
  // the K8s Environment CR for the runtime status, falling back
  // gracefully if a CR was deleted out-of-band.
  //
  // Environment has no Prisma-level relation to Organization (the link is
  // logical, via orgId), so the org info is fetched in a second query and
  // joined in-memory. Both queries are bounded by the same orderBy.
  listAll: adminProcedure.query(async ({ ctx }) => {
    const envs = await prisma.environment.findMany({
      orderBy: { createdAt: "desc" },
    });
    if (envs.length === 0) return [];

    const orgIds = envs.map((e) => e.orgId);
    const [orgs, memberCounts] = await Promise.all([
      prisma.organization.findMany({
        where: { id: { in: orgIds } },
        select: { id: true, name: true, slug: true },
      }),
      prisma.member.groupBy({
        by: ["organizationId"],
        where: { organizationId: { in: orgIds } },
        _count: { _all: true },
      }),
    ]);
    const orgById = new Map(orgs.map((o) => [o.id, o]));
    const memberCountByOrg = new Map(memberCounts.map((m) => [m.organizationId, m._count._all]));

    // Best-effort: read all Environment CRs and join phase + ns by
    // metadata.name. Single LIST instead of N GETs.
    let crIndex: Record<string, { phase?: string; namespace?: string }> = {};
    try {
      const { body } = await ctx.k8sCustomObjects.listClusterCustomObject(
        ENVIRONMENT_GROUP, ENVIRONMENT_VERSION, ENVIRONMENT_PLURAL,
      );
      const items = (body as { items?: Array<{ metadata?: { name?: string }; status?: { phase?: string; namespaceName?: string } }> }).items ?? [];
      for (const it of items) {
        const name = it.metadata?.name;
        if (!name) continue;
        crIndex[name] = {
          phase: it.status?.phase,
          namespace: it.status?.namespaceName,
        };
      }
    } catch (err) {
      // CR list failures shouldn't block the DB-level overview, but log
      // so RBAC drift or apiserver hiccups surface in operator logs.
      console.error("[admin.environments.listAll] CR list failed", {
        err: (err as Error).message,
      });
      crIndex = {};
    }

    return envs.map((e) => ({
      envName: e.envName,
      orgId: e.orgId,
      orgName: orgById.get(e.orgId)?.name ?? e.envName,
      memberCount: memberCountByOrg.get(e.orgId) ?? 0,
      maxAppInstances: e.maxAppInstances,
      maxWorkspaces: e.maxWorkspaces,
      createdAt: e.createdAt,
      phase: crIndex[e.envName]?.phase,
      namespace: crIndex[e.envName]?.namespace,
    }));
  }),

  // Drill-down: full state of one environment — members, every owned
  // AppInstance + Workspace CR in the env's namespace, recent audit
  // filtered to the org.
  getByName: adminProcedure
    .input(z.object({ envName: k8sName("envName") }))
    .query(async ({ ctx, input }) => {
      const env = await prisma.environment.findUnique({
        where: { envName: input.envName },
      });
      if (!env) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Environment not found" });
      }
      const [org, members, recentAudit] = await Promise.all([
        prisma.organization.findUnique({
          where: { id: env.orgId },
          select: { id: true, name: true, slug: true, createdAt: true },
        }),
        prisma.member.findMany({
          where: { organizationId: env.orgId },
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            role: true,
            createdAt: true,
            user: { select: { id: true, name: true, email: true, role: true, banned: true } },
          },
        }),
        prisma.auditLog.findMany({
          where: { organizationId: env.orgId },
          orderBy: { createdAt: "desc" },
          take: 30,
          select: { id: true, userId: true, action: true, resourceId: true, createdAt: true },
        }),
      ]);

      // CR-level reads — phase + ns from the Environment CR, plus
      // every AppInstance/Workspace in the env's namespace. Each block is
      // independently fallible so a missing K8s permission downgrades the
      // affected section to "—" rather than blowing up the whole page.
      let phase: string | undefined;
      let namespace: string | undefined;
      try {
        const { body } = await ctx.k8sCustomObjects.getClusterCustomObject(
          ENVIRONMENT_GROUP, ENVIRONMENT_VERSION, ENVIRONMENT_PLURAL, env.envName,
        );
        const cr = body as { status?: { phase?: string; namespaceName?: string } };
        phase = cr.status?.phase;
        namespace = cr.status?.namespaceName;
      } catch (err) {
        // Best-effort: the env may be DB-only (CR was deleted) or apiserver
        // hiccupped. Don't block the page, but surface the cause.
        if (!isK8sNotFound(err)) {
          console.error("[admin.environments.getByName] Environment CR get failed", {
            envName: env.envName,
            err: (err as Error).message,
          });
        }
      }

      interface NamespacedItem {
        metadata?: { name?: string; creationTimestamp?: string };
        spec?: { templateRef?: string };
        status?: { phase?: string; ready?: boolean; url?: string };
      }
      async function listInNs(plural: string): Promise<NamespacedItem[]> {
        if (!namespace) return [];
        try {
          const { body } = await ctx.k8sCustomObjects.listNamespacedCustomObject(
            ENVIRONMENT_GROUP, ENVIRONMENT_VERSION, namespace, plural,
          );
          return ((body as { items?: NamespacedItem[] }).items ?? []);
        } catch (err) {
          console.error("[admin.environments.getByName] CR list failed", {
            namespace,
            plural,
            err: (err as Error).message,
          });
          return [];
        }
      }
      const [appInstanceItems, workspaceItems] = await Promise.all([
        listInNs(APPINSTANCE_PLURAL),
        listInNs(WORKSPACE_PLURAL),
      ]);
      const appInstances = appInstanceItems.map((it) => ({
        name: it.metadata?.name ?? "",
        templateRef: it.spec?.templateRef ?? "",
        phase: it.status?.phase ?? "",
        ready: !!it.status?.ready,
        url: it.status?.url ?? "",
        createdAt: it.metadata?.creationTimestamp ?? "",
      }));
      const workspaces = workspaceItems.map((it) => ({
        name: it.metadata?.name ?? "",
        phase: it.status?.phase ?? "",
        ready: !!it.status?.ready,
        url: it.status?.url ?? "",
        createdAt: it.metadata?.creationTimestamp ?? "",
      }));

      return {
        envName: env.envName,
        orgId: env.orgId,
        orgName: org?.name ?? env.envName,
        orgSlug: org?.slug ?? null,
        createdAt: env.createdAt,
        maxAppInstances: env.maxAppInstances,
        maxWorkspaces: env.maxWorkspaces,
        phase,
        namespace,
        members: members.map((m) => ({
          memberId: m.id,
          role: m.role,
          joinedAt: m.createdAt,
          userId: m.user.id,
          name: m.user.name,
          email: m.user.email,
          platformRole: m.user.role,
          banned: !!m.user.banned,
        })),
        appInstances,
        workspaces,
        recentAudit,
      };
    }),

  // Admin-side delete. Differs from environment.delete in two ways:
  //   1. No membership gate — admins can delete any env, including those
  //      they don't belong to (clean-up after another owner abandons one).
  //   2. Fully idempotent at both the CR and DB layer — survives partial
  //      states left by previous failed deletes or out-of-band kubectl
  //      operations, so orphan DB rows can always be reconciled.
  // The order is: CR first, then DB. CR delete failures other than
  // NotFound abort the run (so a permissions issue is visible instead of
  // silently dropping the DB row while the CR + its namespace stick around).
  delete: adminProcedure
    .input(z.object({ envName: k8sName("envName") }))
    .mutation(async ({ ctx, input }) => {
      // 1. Fetch env first (we may need orgId for the DB cleanup).
      const env = await prisma.environment.findUnique({
        where: { envName: input.envName },
      });

      // 2. Delete the CR. NotFound is acceptable — it might already be
      //    gone (kubectl delete from outside, or this is a retry).
      try {
        await ctx.k8sCustomObjects.deleteClusterCustomObject(
          ENVIRONMENT_GROUP, ENVIRONMENT_VERSION, ENVIRONMENT_PLURAL, input.envName,
        );
      } catch (err) {
        if (!isK8sNotFound(err)) {
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: `Failed to delete CR for "${input.envName}": ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }

      // 3. DB cleanup — child rows first, then env, then organization.
      //    Wrapped in a transaction so a mid-sequence failure can't leave
      //    half-deleted state. The .delete calls are nested in try/catch
      //    on already-deleted rows (admin re-runs are common); deleteMany
      //    is naturally idempotent.
      if (env) {
        try {
          await prisma.$transaction([
            prisma.member.deleteMany({ where: { organizationId: env.orgId } }),
            prisma.invitation.deleteMany({ where: { organizationId: env.orgId } }),
            prisma.environment.delete({ where: { envName: input.envName } }),
            prisma.organization.delete({ where: { id: env.orgId } }),
          ]);
        } catch (err) {
          // Rows may already be gone from a previous partial run — that's
          // RecordNotFound (P2025). Other errors are real.
          const code = (err as { code?: string }).code;
          if (code !== "P2025") {
            throw err;
          }
        }
      }

      await writeAudit({
        userId: ctx.session.user.id,
        organizationId: env?.orgId,
        action: "admin.environment.delete",
        resourceId: input.envName,
      });

      return { deleted: input.envName };
    }),

  setQuota: adminProcedure
    .input(
      z.object({
        envName: k8sName("envName"),
        // 0 or negative disables the cap (unlimited). The enforceQuota helper
        // already treats `cap <= 0` as unlimited.
        maxAppInstances: z.number().int().min(0),
        maxWorkspaces: z.number().int().min(0),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const updated = await prisma.environment.updateMany({
        where: { envName: input.envName },
        data: {
          maxAppInstances: input.maxAppInstances,
          maxWorkspaces: input.maxWorkspaces,
        },
      });
      if (updated.count === 0) {
        throw new TRPCError({ code: "NOT_FOUND", message: `Environment "${input.envName}" not found` });
      }
      await writeAudit({
        userId: ctx.session.user.id,
        action: "admin.environment.setQuota",
        resourceId: input.envName,
        metadata: {
          maxAppInstances: input.maxAppInstances,
          maxWorkspaces: input.maxWorkspaces,
        },
      });
      return { ok: true as const };
    }),
});
