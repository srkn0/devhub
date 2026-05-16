import prisma from "@devhub/db";
import { TRPCError } from "@trpc/server";
import z from "zod";

import { protectedProcedure, router } from "../index";

const ENV_RESOURCE_PREFIXES = ["env."];

/**
 * Audit log reader. The auditLog table is already written to by mutations in
 * the environments router (env.create / env.delete / env.member.*). Per-env
 * filtering is best-effort: env-scoped actions store the env name in
 * `resourceId`, so passing `envName` filters by that.
 *
 * TODO(M2): when other routers start writing audit entries (instance.create,
 * workspace.create, etc.), broaden the filter scheme.
 */
export const auditRouter = router({
  list: protectedProcedure
    .input(
      z
        .object({
          envName: z.string().optional(),
          limit: z.number().int().min(1).max(200).default(50),
        })
        .default({ limit: 50 }),
    )
    .query(async ({ ctx, input }) => {
      try {
        const where = input.envName
          ? {
              OR: [
                { resourceId: input.envName, action: { startsWith: "env." } },
              ],
            }
          : undefined;

        const rows = await prisma.auditLog.findMany({
          where,
          orderBy: { createdAt: "desc" },
          take: input.limit,
        });

        if (rows.length === 0) return [];

        const userIds = Array.from(new Set(rows.map((r) => r.userId)));
        const users = await prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, name: true, email: true },
        });
        const userById = Object.fromEntries(users.map((u) => [u.id, u]));
        const currentUserId = ctx.session.user.id;

        return rows.map((r) => {
          const u = userById[r.userId];
          return {
            id: r.id,
            action: r.action,
            resourceId: r.resourceId,
            metadata: r.metadata,
            createdAt: r.createdAt.toISOString(),
            actor: {
              id: r.userId,
              name: u?.name ?? "Unknown",
              email: u?.email ?? "",
              isYou: r.userId === currentUserId,
            },
          };
        });
      } catch (err) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to read audit log",
          cause: err,
        });
      }
    }),
});

// Suppress unused-warning for the constant — kept for future filter expansion.
void ENV_RESOURCE_PREFIXES;
