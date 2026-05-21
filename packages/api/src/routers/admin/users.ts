import prisma from "@devhub/db";
import { TRPCError } from "@trpc/server";
import z from "zod";

import { adminProcedure, router } from "../../index";
import { writeAudit } from "../../lib/audit";
import { AUDIT_ACTIONS } from "../../lib/audit-actions";
import { cuid } from "../../lib/k8s-names";

const ROLE_VALUES = ["admin", "user"] as const;

export const usersRouter = router({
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
    .input(z.object({ userId: cuid("userId"), role: z.enum(ROLE_VALUES) }))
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
        action: AUDIT_ACTIONS.adminUserSetRole,
        resourceId: input.userId,
        metadata: { role: input.role },
      });
      return { ok: true as const };
    }),

  setBan: adminProcedure
    .input(
      z.object({
        userId: cuid("userId"),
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
        action: input.banned ? AUDIT_ACTIONS.adminUserBan : AUDIT_ACTIONS.adminUserUnban,
        resourceId: input.userId,
        metadata: input.reason ? { reason: input.reason } : undefined,
      });
      return { ok: true as const };
    }),

  delete: adminProcedure
    .input(z.object({ userId: cuid("userId") }))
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
        action: AUDIT_ACTIONS.adminUserDelete,
        resourceId: input.userId,
      });
      return { ok: true as const };
    }),

  // Drill-down: profile + every environment the user is a member of, with
  // the role + the env's quota for context. Audit log filtered to the user
  // is fetched in a second query (limited to the most recent N actions to
  // keep the response bounded).
  getById: adminProcedure
    .input(z.object({ userId: cuid("userId") }))
    .query(async ({ input }) => {
      const user = await prisma.user.findUnique({
        where: { id: input.userId },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          banned: true,
          banReason: true,
          banExpires: true,
          emailVerified: true,
          createdAt: true,
          updatedAt: true,
        },
      });
      if (!user) {
        throw new TRPCError({ code: "NOT_FOUND", message: "User not found" });
      }
      const memberships = await prisma.member.findMany({
        where: { userId: input.userId },
        select: {
          id: true,
          role: true,
          createdAt: true,
          organizationId: true,
        },
        orderBy: { createdAt: "asc" },
      });
      const orgIds = memberships.map((m) => m.organizationId);
      const [orgs, envs, recentAudit] = await Promise.all([
        prisma.organization.findMany({
          where: { id: { in: orgIds } },
          select: { id: true, name: true },
        }),
        prisma.environment.findMany({
          where: { orgId: { in: orgIds } },
          select: { envName: true, orgId: true, maxAppInstances: true, maxWorkspaces: true },
        }),
        prisma.auditLog.findMany({
          where: { userId: input.userId },
          orderBy: { createdAt: "desc" },
          take: 30,
          select: {
            id: true,
            action: true,
            resourceId: true,
            organizationId: true,
            createdAt: true,
          },
        }),
      ]);
      const orgById = new Map(orgs.map((o) => [o.id, o]));
      const envByOrg = new Map(envs.map((e) => [e.orgId, e]));
      return {
        user,
        memberships: memberships.map((m) => {
          const env = envByOrg.get(m.organizationId);
          return {
            id: m.id,
            role: m.role,
            joinedAt: m.createdAt,
            orgName: orgById.get(m.organizationId)?.name ?? "",
            envName: env?.envName ?? null,
            maxAppInstances: env?.maxAppInstances ?? null,
            maxWorkspaces: env?.maxWorkspaces ?? null,
          };
        }),
        recentAudit,
      };
    }),
});
