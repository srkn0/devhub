import prisma from "@devhub/db";
import { getActiveOrgId } from "@devhub/auth/types";
import { TRPCError } from "@trpc/server";

import { protectedProcedure } from "../index";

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
export const tenantProcedure = protectedProcedure.use(async ({ ctx, next }) => {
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
