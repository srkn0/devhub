import prisma from "@devhub/db";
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
 *
 * Pagination uses a cursor over (createdAt, id). New entries since the last
 * fetch land on the next "Load more" call; the page won't re-show entries
 * already on screen.
 */
export const auditRouter = router({
  list: protectedProcedure
    .input(
      z
        .object({
          envName: z.string().optional(),
          limit: z.number().int().min(1).max(200).default(50),
          // Opaque cursor — the id of the last row from the previous page.
          // Prisma's stable `cursor + take + skip:1` pagination handles this.
          cursor: z.string().optional(),
        })
        .default({ limit: 50 }),
    )
    .query(async ({ ctx, input }) => {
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
        take: input.limit + 1, // overfetch by 1 to know if there's a next page
        ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
      });

      const hasMore = rows.length > input.limit;
      const page = hasMore ? rows.slice(0, input.limit) : rows;
      const nextCursor = hasMore ? page[page.length - 1]!.id : null;

      if (page.length === 0) return { entries: [], nextCursor };

      const userIds = Array.from(new Set(page.map((r) => r.userId)));
      const users = await prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, name: true, email: true },
      });
      const userById = Object.fromEntries(users.map((u) => [u.id, u]));
      const currentUserId = ctx.session.user.id;

      const entries = page.map((r) => {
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

      return { entries, nextCursor };
    }),
});
