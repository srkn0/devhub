import prisma from "@devhub/db";
import { TRPCError } from "@trpc/server";
import z from "zod";

import { protectedProcedure, router } from "../index";

/**
 * Audit log reader. The auditLog table is written by the environments,
 * app-instances, workspaces, and app-templates routers. Per-env filtering
 * uses the AuditLog.organizationId column (populated by writeAudit on every
 * tenant-scoped action). Cluster-scoped actions — template.* and the like —
 * have organizationId NULL and are excluded from per-env listings.
 *
 * Pagination uses a stable cursor over the row id. The first page omits
 * `cursor`; subsequent calls pass the previous response's `nextCursor`.
 *
 * Access: passing `envName` requires the caller to be a member of that
 * environment's organization; omitting it returns the unscoped cross-tenant
 * log and is restricted to platform admins. Both are enforced server-side —
 * page-level gating in the web app is not a security boundary.
 */
export const auditRouter = router({
  list: protectedProcedure
    .input(
      z
        .object({
          /** Filter by environment name. Resolves to AuditLog.organizationId server-side. */
          envName: z.string().optional(),
          limit: z.number().int().min(1).max(200).default(50),
          cursor: z.string().optional(),
        })
        .default({ limit: 50 }),
    )
    .query(async ({ ctx, input }) => {
      // Platform admins (Better-Auth user.role, same check as adminProcedure)
      // may read any environment's log and the unscoped cross-tenant view.
      // Everyone else is limited to environments they belong to.
      const isPlatformAdmin =
        (ctx.session.user as { role?: string }).role === "admin";

      let where: { organizationId: string } | undefined;
      if (input.envName) {
        const env = await prisma.environment.findUnique({
          where: { envName: input.envName },
          select: { orgId: true },
        });
        if (!env) return { entries: [], nextCursor: null };
        if (!isPlatformAdmin) {
          const member = await prisma.member.findFirst({
            where: { userId: ctx.session.user.id, organizationId: env.orgId },
            select: { id: true },
          });
          if (!member) {
            throw new TRPCError({
              code: "FORBIDDEN",
              message: "You are not a member of this environment.",
            });
          }
        }
        where = { organizationId: env.orgId };
      } else if (!isPlatformAdmin) {
        // No envName means the unscoped, cross-tenant log — platform admin only.
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Platform admin access required for the full audit log.",
        });
      }

      const rows = await prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: input.limit + 1, // overfetch by 1 to detect hasMore
        ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
      });

      const hasMore = rows.length > input.limit;
      const page = hasMore ? rows.slice(0, input.limit) : rows;
      const nextCursor = hasMore ? page[page.length - 1]!.id : null;

      if (page.length === 0) return { entries: [], nextCursor };

      // Audit rows have nullable userId now (SetNull on user delete). Skip
      // the user lookup for orphaned rows; their actor renders as "Unknown".
      const userIds = Array.from(
        new Set(page.map((r) => r.userId).filter((id): id is string => !!id)),
      );
      const users = userIds.length
        ? await prisma.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, name: true, email: true },
          })
        : [];
      const userById = Object.fromEntries(users.map((u) => [u.id, u]));
      const currentUserId = ctx.session.user.id;

      const entries = page.map((r) => {
        const u = r.userId ? userById[r.userId] : undefined;
        return {
          id: r.id,
          action: r.action,
          resourceId: r.resourceId,
          metadata: r.metadata,
          createdAt: r.createdAt.toISOString(),
          actor: {
            id: r.userId ?? "",
            name: u?.name ?? "Unknown",
            email: u?.email ?? "",
            isYou: !!r.userId && r.userId === currentUserId,
          },
        };
      });

      return { entries, nextCursor };
    }),
});
