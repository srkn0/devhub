import { initTRPC, TRPCError } from "@trpc/server";
import { ZodError } from "zod";

import type { Context } from "./context";
import { writeAudit } from "./lib/audit";
import { AUDIT_ACTIONS } from "./lib/audit-actions";

// errorFormatter handles exactly one case: input-validation failures arrive
// with a ZodError on `error.cause`, and tRPC's default `message` for those is
// the raw JSON.stringify of the Zod issues array — unreadable in a UI toast.
// Rewrite the message to the issues' own human-readable text.
//
// Every other error type is returned untouched. In particular this never
// serializes `error.cause` for non-Zod errors: k8s-errors.ts stores raw
// Kubernetes apiserver errors there, and shipping those to clients would leak
// internal cluster detail (RBAC reasons, resource names, apiserver paths).
export const t = initTRPC.context<Context>().create({
  errorFormatter({ shape, error }) {
    if (error.cause instanceof ZodError) {
      return {
        ...shape,
        message: error.cause.issues.map((issue) => issue.message).join("; "),
      };
    }
    return shape;
  },
});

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
      // A `Map` is insertion-ordered, so `keys().next()` is the bucket that
      // has been touched least recently — every access below re-inserts its
      // bucket at the tail, making the head the least-recently-used entry.
      const lruKey = mutationBuckets.keys().next().value;
      if (lruKey !== undefined) mutationBuckets.delete(lruKey);
    }
    mutationBuckets.set(userId, { count: 1, resetAt: now + MUTATION_WINDOW_MS });
    return { ok: true, retryAfterMs: 0 };
  }
  if (existing.count >= MUTATION_LIMIT_PER_MIN) {
    return { ok: false, retryAfterMs: existing.resetAt - now };
  }
  existing.count += 1;
  // Refresh recency: delete + re-set moves this bucket to the tail of the
  // Map's iteration order so it isn't a candidate for LRU eviction.
  mutationBuckets.delete(userId);
  mutationBuckets.set(userId, existing);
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

/**
 * Denial-logging middleware. Catches a FORBIDDEN / UNAUTHORIZED outcome and
 * writes a best-effort audit row before propagating the error unchanged.
 *
 * tRPC surfaces a handler failure two ways depending on where it was thrown:
 * an inner middleware/handler throw arrives as `result.ok === false`, while a
 * throw from this same middleware stack can still escape as an exception — so
 * both paths are handled. The audit insert is best-effort (writeAudit swallows
 * its own DB errors); a failed audit write must never change the response.
 *
 * Applied to `tenantProcedure` and `adminProcedure` — the procedures that gate
 * tenant- and platform-scoped resources, where a denial is security-relevant.
 */
export const denialAuditMiddleware = t.middleware(async ({ ctx, path, type, next }) => {
  async function recordDenial(error: TRPCError) {
    if (error.code !== "FORBIDDEN" && error.code !== "UNAUTHORIZED") return;
    // userId may be absent on an UNAUTHORIZED denial (no session) — fall back
    // to "anonymous" so the row is still written.
    const userId = ctx.session?.user?.id ?? "anonymous";
    await writeAudit({
      userId,
      action: AUDIT_ACTIONS.accessDenied,
      resourceId: path,
      metadata: { path, type, code: error.code },
    });
  }

  let result: Awaited<ReturnType<typeof next>>;
  try {
    result = await next();
  } catch (err) {
    if (err instanceof TRPCError) await recordDenial(err);
    throw err;
  }
  if (!result.ok && result.error instanceof TRPCError) {
    await recordDenial(result.error);
  }
  return result;
});

// denialAuditMiddleware is registered BEFORE the admin-role check so it sits
// outside it: a FORBIDDEN thrown by the role check propagates back up through
// this middleware's `next()` and gets logged. Registering it after would make
// it the innermost middleware — the role check would throw before it ran.
export const adminProcedure = protectedProcedure
  .use(denialAuditMiddleware)
  .use(({ ctx, next }) => {
    const user = ctx.session.user as { role?: string };
    if (user.role !== "admin") {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Admin access required",
      });
    }
    return next({ ctx });
  });
