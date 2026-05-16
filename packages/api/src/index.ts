import { initTRPC, TRPCError } from "@trpc/server";

import type { Context } from "./context";

export const t = initTRPC.context<Context>().create();

export const router = t.router;

/**
 * Wraps every procedure with a wide-event enrichment: procedure name + type
 * go onto the request's evlog before the handler runs, duration + status
 * land after. Errors are captured as `log.error()` so the wide event for
 * the request includes the failure mode without needing a separate logger.
 *
 * Hono's evlog middleware emits the wide event when the HTTP request
 * finishes, so nothing here needs to call `emit()`.
 */
const loggingMiddleware = t.middleware(async ({ ctx, path, type, next }) => {
  const start = Date.now();
  ctx.log?.set({ trpc: { path, type } });
  const result = await next();
  const durationMs = Date.now() - start;
  if (!result.ok) {
    ctx.log?.error(result.error, { trpc: { durationMs, ok: false } });
  } else {
    ctx.log?.set({ trpc: { durationMs, ok: true } });
  }
  return result;
});

export const publicProcedure = t.procedure.use(loggingMiddleware);

/**
 * Per-user mutation rate limit, in-memory token bucket. Tuned for "stop a
 * runaway script from filling the cluster", not adversarial abuse from many
 * IPs. For multi-replica deployments swap this for Redis-backed INCR+EXPIRE.
 */
const MUTATION_LIMIT_PER_MIN = parseInt(process.env.TRPC_MUTATION_LIMIT_PER_MIN ?? "60", 10);
const MUTATION_WINDOW_MS = 60_000;
const MUTATION_MAX_BUCKETS = 10_000;

const mutationBuckets = new Map<string, { count: number; resetAt: number }>();

function takeMutationToken(userId: string): { ok: boolean; retryAfterMs: number } {
  const now = Date.now();
  const existing = mutationBuckets.get(userId);
  if (!existing || existing.resetAt <= now) {
    if (mutationBuckets.size >= MUTATION_MAX_BUCKETS) {
      const firstKey = mutationBuckets.keys().next().value;
      if (firstKey !== undefined) mutationBuckets.delete(firstKey);
    }
    mutationBuckets.set(userId, { count: 1, resetAt: now + MUTATION_WINDOW_MS });
    return { ok: true, retryAfterMs: 0 };
  }
  if (existing.count >= MUTATION_LIMIT_PER_MIN) {
    return { ok: false, retryAfterMs: existing.resetAt - now };
  }
  existing.count += 1;
  return { ok: true, retryAfterMs: 0 };
}

export const protectedProcedure = publicProcedure
  .use(({ ctx, next }) => {
    if (!ctx.session) {
      throw new TRPCError({
        code: "UNAUTHORIZED",
        message: "Authentication required",
        cause: "No session",
      });
    }
    ctx.log?.set({ user: { id: ctx.session.user.id } });
    return next({
      ctx: {
        ...ctx,
        session: ctx.session,
      },
    });
  })
  // Mutation rate-limit applied AFTER the auth check so the bucket key
  // (userId) is always present. Queries pass through.
  .use(({ ctx, type, next }) => {
    if (type !== "mutation") return next();
    const { ok, retryAfterMs } = takeMutationToken(ctx.session.user.id);
    if (!ok) {
      throw new TRPCError({
        code: "TOO_MANY_REQUESTS",
        message: `Rate limit exceeded. Try again in ${Math.ceil(retryAfterMs / 1000)}s.`,
      });
    }
    return next();
  });

export const adminProcedure = protectedProcedure.use(({ ctx, next }) => {
  const user = ctx.session.user as { role?: string };
  if (user.role !== "admin") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Admin access required",
    });
  }
  return next({ ctx });
});
