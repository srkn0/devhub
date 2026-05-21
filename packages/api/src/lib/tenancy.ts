import prisma from "@devhub/db";
import { getActiveOrgId } from "@devhub/auth/types";
import type { CustomObjectsApi } from "@kubernetes/client-node";
import { TRPCError } from "@trpc/server";

import { denialAuditMiddleware, protectedProcedure } from "../index";
import {
  APPINSTANCE_GROUP,
  APPINSTANCE_PLURAL,
  APPINSTANCE_VERSION,
  WORKSPACE_GROUP,
  WORKSPACE_PLURAL,
  WORKSPACE_VERSION,
} from "../k8s-constants";

/**
 * tenantProcedure resolves the caller's active environment once and exposes
 * it to the handler via `ctx`. It enforces three invariants on every call:
 *
 *  1. The session has an `activeOrganizationId` set.
 *  2. The caller is still a `Member` of that organization (defense in depth
 *     for the case where a member was removed but their session lives on).
 *  3. A backing `Environment` row exists for that org and has been
 *     provisioned (i.e. has a namespace).
 *
 * Handlers downstream get `ctx.namespace`, `ctx.env`, and `ctx.member` and
 * can rely on them without re-checking.
 */
// denialAuditMiddleware is registered first so it sits outside the tenant
// resolution below — a FORBIDDEN thrown when the caller is no longer a member
// propagates back up through it and gets written to the audit log.
export const tenantProcedure = protectedProcedure
  .use(denialAuditMiddleware)
  .use(async ({ ctx, next }) => {
    const orgId = getActiveOrgId(ctx.session);
    if (!orgId) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "No active environment. Switch to an environment first.",
      });
    }

    const userId = ctx.session.user.id;
    const member = await prisma.member.findFirst({
      where: { userId, organizationId: orgId },
      select: { id: true, role: true, organizationId: true },
    });
    if (!member) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "You are no longer a member of this environment.",
      });
    }

    const env = await prisma.environment.findUnique({ where: { orgId } });
    if (!env) {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "Active environment is not provisioned yet.",
      });
    }

    ctx.log?.set({ tenant: { orgId, envName: env.envName, role: member.role } });
    return next({
      ctx: {
        ...ctx,
        namespace: `devhub-${env.envName}`,
        env,
        member,
      },
    });
  });

/**
 * resolveTenant is the procedural version of tenantProcedure for callers
 * outside the tRPC stack (e.g. the SSE log endpoint). It applies the same
 * three checks and returns the same shape.
 */
export async function resolveTenant(
  userId: string,
  orgId: string | null,
): Promise<{ namespace: string; env: { envName: string; orgId: string }; member: { role: string } }> {
  if (!orgId) {
    throw new TenantError("BAD_REQUEST", "No active environment");
  }
  const member = await prisma.member.findFirst({
    where: { userId, organizationId: orgId },
    select: { id: true, role: true },
  });
  if (!member) {
    throw new TenantError("FORBIDDEN", "Not a member of this environment");
  }
  const env = await prisma.environment.findUnique({ where: { orgId } });
  if (!env) {
    throw new TenantError("NOT_FOUND", "Active environment not provisioned");
  }
  return {
    namespace: `devhub-${env.envName}`,
    env: { envName: env.envName, orgId: env.orgId },
    member: { role: member.role },
  };
}

export class TenantError extends Error {
  constructor(
    public readonly code: "BAD_REQUEST" | "FORBIDDEN" | "NOT_FOUND",
    message: string,
  ) {
    super(message);
    this.name = "TenantError";
  }
}

/**
 * namespaceLockKey derives a stable 64-bit-safe integer from a namespace
 * string for use as the key of a Postgres `pg_advisory_xact_lock`.
 *
 * It is an FNV-1a 32-bit hash returned as a `bigint` so it always fits the
 * Postgres `bigint` argument and can never collide with the int4/int4 overload.
 * 32 bits is plenty: the key space only needs to spread one namespace per
 * environment, and an occasional hash collision just means two unrelated
 * environments briefly serialize their creates — correct, only marginally
 * less concurrent.
 */
export function namespaceLockKey(namespace: string): bigint {
  let hash = 0x811c9dc5; // FNV offset basis
  for (let i = 0; i < namespace.length; i++) {
    hash ^= namespace.charCodeAt(i);
    // FNV prime multiply, kept in 32-bit range via Math.imul.
    hash = Math.imul(hash, 0x01000193);
  }
  // `>>> 0` coerces to an unsigned 32-bit int; widen to bigint for Postgres.
  return BigInt(hash >>> 0);
}

/**
 * enforceQuota counts the current AppInstance / Workspace CRs in a namespace
 * and throws TRPCError("FORBIDDEN") if creating one more would breach the
 * environment's cap. Called from app-instances.create and workspaces.create
 * before the K8s mutation.
 */
export async function enforceQuota(
  k8s: CustomObjectsApi,
  env: { envName: string; maxAppInstances: number; maxWorkspaces: number },
  namespace: string,
  kind: "appInstance" | "workspace",
  knownCount?: number,
): Promise<void> {
  const isInstance = kind === "appInstance";
  const cap = isInstance ? env.maxAppInstances : env.maxWorkspaces;
  // If a cap is somehow zero/negative, treat as unlimited rather than
  // locking the env out — admins can set it explicitly via DB if they want
  // a hard zero.
  if (cap <= 0) return;

  // The caller may have already LISTed this namespace's CRs (e.g. the manifest
  // single-instance guard in app-instances.create) — accept that count to skip
  // a duplicate LIST.
  let count = knownCount;
  if (count === undefined) {
    const group = isInstance ? APPINSTANCE_GROUP : WORKSPACE_GROUP;
    const version = isInstance ? APPINSTANCE_VERSION : WORKSPACE_VERSION;
    const plural = isInstance ? APPINSTANCE_PLURAL : WORKSPACE_PLURAL;

    // Retry the LIST once on transient failure. A genuinely-flaky apiserver
    // shouldn't block a legit create, but we won't silently let a denial of
    // service against the LIST endpoint become a quota bypass either.
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { body } = await k8s.listNamespacedCustomObject(group, version, namespace, plural);
        count = ((body as { items?: unknown[] }).items ?? []).length;
        lastErr = undefined;
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (lastErr !== undefined) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: `Failed to verify ${kind} quota for "${env.envName}" — refusing to create.`,
        cause: lastErr,
      });
    }
  }

  if ((count ?? 0) >= cap) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `Environment "${env.envName}" has reached its ${kind} quota (${cap}). Delete an existing one or ask an admin to raise the cap.`,
    });
  }
}
