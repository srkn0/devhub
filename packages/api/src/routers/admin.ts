import prisma from "@devhub/db";
import { TRPCError } from "@trpc/server";
import z from "zod";

import { adminProcedure, router } from "../index";
import {
  APPINSTANCE_PLURAL,
  DEVENV_GROUP,
  DEVENV_VERSION,
  DEVENV_PLURAL,
  WORKSPACE_PLURAL,
} from "../k8s-constants";
import { writeAudit } from "../lib/audit";

const ROLE_VALUES = ["admin", "user"] as const;

// Counts the items in a cluster-scoped CR list response. The k8s client
// types `body` as `unknown`, so we narrow defensively.
function countCRItems(body: unknown): number {
  if (typeof body !== "object" || body === null) return 0;
  const items = (body as { items?: unknown }).items;
  return Array.isArray(items) ? items.length : 0;
}

const usersRouter = router({
  // Paginated user listing. BetterAuth's admin plugin exposes an equivalent
  // HTTP endpoint, but going through Prisma directly avoids forwarding
  // session headers and gives full control over the projected columns.
  list: adminProcedure
    .input(
      z.object({
        limit: z.number().int().min(1).max(200).default(50),
        offset: z.number().int().min(0).default(0),
        search: z.string().optional(),
      }),
    )
    .query(async ({ input }) => {
      const where = input.search
        ? {
            OR: [
              { email: { contains: input.search, mode: "insensitive" as const } },
              { name: { contains: input.search, mode: "insensitive" as const } },
            ],
          }
        : {};
      const [items, total] = await Promise.all([
        prisma.user.findMany({
          where,
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
            banned: true,
            banReason: true,
            banExpires: true,
            createdAt: true,
            _count: { select: { members: true, sessions: true } },
          },
          orderBy: { createdAt: "asc" },
          take: input.limit,
          skip: input.offset,
        }),
        prisma.user.count({ where }),
      ]);
      return { items, total };
    }),

  setRole: adminProcedure
    .input(z.object({ userId: z.string(), role: z.enum(ROLE_VALUES) }))
    .mutation(async ({ ctx, input }) => {
      // Admins can't change their own role. The intended workflow is "ask
      // another admin to demote you" — that way the platform can't end up
      // in a state where the acting admin accidentally clicks themselves
      // out of admin and then loses access to /admin/users to recover.
      if (input.userId === ctx.session.user.id) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Cannot change your own role — ask another admin",
        });
      }
      // Belt-and-suspenders: even if self-edit were allowed, refuse a
      // demotion that would leave zero admins. Counts current admins
      // excluding the target.
      if (input.role !== "admin") {
        const otherAdmins = await prisma.user.count({
          where: { role: "admin", id: { not: input.userId } },
        });
        if (otherAdmins === 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Cannot demote the last admin",
          });
        }
      }
      await prisma.user.update({
        where: { id: input.userId },
        data: { role: input.role },
      });
      await writeAudit({
        userId: ctx.session.user.id,
        action: "admin.user.setRole",
        resourceId: input.userId,
        metadata: { role: input.role },
      });
      return { ok: true as const };
    }),

  setBan: adminProcedure
    .input(
      z.object({
        userId: z.string(),
        banned: z.boolean(),
        reason: z.string().max(500).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.userId === ctx.session.user.id) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot ban yourself" });
      }
      await prisma.user.update({
        where: { id: input.userId },
        data: {
          banned: input.banned,
          banReason: input.banned ? (input.reason ?? null) : null,
          banExpires: null,
        },
      });
      if (input.banned) {
        // Banned user keeps no foothold — terminate every active session.
        await prisma.session.deleteMany({ where: { userId: input.userId } });
      }
      await writeAudit({
        userId: ctx.session.user.id,
        action: input.banned ? "admin.user.ban" : "admin.user.unban",
        resourceId: input.userId,
        metadata: input.reason ? { reason: input.reason } : undefined,
      });
      return { ok: true as const };
    }),

  delete: adminProcedure
    .input(z.object({ userId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      if (input.userId === ctx.session.user.id) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot delete yourself" });
      }
      // Cascade is handled by the schema's foreign-key onDelete clauses
      // (sessions, accounts, members, invitations, audit logs). We don't
      // delete the K8s namespaces here — an admin who needs to also tear
      // down a user's environments should delete those CRs first.
      await prisma.user.delete({ where: { id: input.userId } });
      await writeAudit({
        userId: ctx.session.user.id,
        action: "admin.user.delete",
        resourceId: input.userId,
      });
      return { ok: true as const };
    }),
});

const environmentsRouter = router({
  // Cluster-wide environment list (every org, every member). Cross-references
  // the K8s DeveloperEnvironment CR for the runtime status, falling back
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

    // Best-effort: read all DeveloperEnvironment CRs and join phase + ns by
    // metadata.name. Single LIST instead of N GETs.
    let crIndex: Record<string, { phase?: string; namespace?: string }> = {};
    try {
      const { body } = await ctx.k8sCustomObjects.listClusterCustomObject(
        DEVENV_GROUP, DEVENV_VERSION, DEVENV_PLURAL,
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
    } catch {
      // CR list failures shouldn't block the DB-level overview.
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

  setQuota: adminProcedure
    .input(
      z.object({
        envName: z.string(),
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

const overviewRouter = router({
  // Counts surfaced on /admin. Fans out — DB queries in parallel with the
  // three CR LIST calls. Each branch is independently fallible so a missing
  // K8s permission doesn't blank the whole dashboard.
  stats: adminProcedure.query(async ({ ctx }) => {
    async function safeCRCount(plural: string): Promise<number | null> {
      try {
        const { body } = await ctx.k8sCustomObjects.listClusterCustomObject(
          DEVENV_GROUP, DEVENV_VERSION, plural,
        );
        return countCRItems(body);
      } catch {
        return null;
      }
    }
    const [userCount, envCount, devenvCount, appinstanceCount, workspaceCount, recentEvents] = await Promise.all([
      prisma.user.count(),
      prisma.environment.count(),
      safeCRCount(DEVENV_PLURAL),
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
      developerEnvironmentsCR: devenvCount,
      appInstances: appinstanceCount,
      workspaces: workspaceCount,
      recentAudit: recentEvents,
    };
  }),
});

export const adminRouter = router({
  overview: overviewRouter,
  users: usersRouter,
  environments: environmentsRouter,
});
