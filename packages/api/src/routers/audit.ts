import prisma from "@devhub/db";
import { TRPCError } from "@trpc/server";
import z from "zod";

import { protectedProcedure, router } from "../index";

/**
 * Audit log reader. The auditLog table is written to by the environments,
 * app-instances, workspaces, and app-templates routers. Per-env filtering
 * surfaces three classes of entry:
 *   - env.*       → resourceId is the env name
 *   - instance.*  → metadata.envName matches the requested env
 *   - workspace.* → metadata.envName matches the requested env
 * template.* entries are cluster-scoped (never tied to a specific env) and
 * are excluded from per-env listings.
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
                {
                  action: { startsWith: "instance." },
                  metadata: { path: ["envName"], equals: input.envName },
                },
                {
                  action: { startsWith: "workspace." },
                  metadata: { path: ["envName"], equals: input.envName },
                },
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
