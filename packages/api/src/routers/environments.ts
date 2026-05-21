import prisma from "@devhub/db";
import { TRPCError } from "@trpc/server";
import { randomUUID } from "crypto";
import z from "zod";

import { protectedProcedure, router } from "../index";
import { ENVIRONMENT_GROUP, ENVIRONMENT_PLURAL, ENVIRONMENT_VERSION } from "../k8s-constants";
import { writeAudit } from "../lib/audit";
import { AUDIT_ACTIONS } from "../lib/audit-actions";
import { isK8sAlreadyExists, isK8sNotFound, k8sErrorToTRPC } from "../lib/k8s-errors";

interface EnvironmentObject {
  metadata: { name: string; creationTimestamp: string };
  spec: { ownerEmail: string };
  status?: {
    phase?: string;
    namespaceName?: string;
    conditions?: Array<{ type: string; status: string }>;
  };
}

interface EnvironmentList {
  items: EnvironmentObject[];
}

async function requireMembership(
  userId: string,
  envName: string,
  allowedRoles?: string[],
) {
  const env = await prisma.environment.findUnique({ where: { envName } });
  if (!env) throw new TRPCError({ code: "NOT_FOUND", message: "Environment not found" });

  const member = await prisma.member.findFirst({
    where: { userId, organizationId: env.orgId },
  });
  if (!member) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Not a member of this environment" });
  }
  if (allowedRoles && !allowedRoles.includes(member.role)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Insufficient permissions" });
  }
  return { env, member };
}

export const environmentsRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const memberships = await prisma.member.findMany({
      where: { userId },
      select: { organizationId: true, role: true },
    });
    if (memberships.length === 0) return [];

    const envRecords = await prisma.environment.findMany({
      where: { orgId: { in: memberships.map((m) => m.organizationId) } },
      select: { envName: true, orgId: true },
    });
    const roleByOrgId = Object.fromEntries(memberships.map((m) => [m.organizationId, m.role]));
    const userEnvNames = new Set(envRecords.map((e) => e.envName));
    const orgIdByEnv = Object.fromEntries(envRecords.map((e) => [e.envName, e.orgId]));

    let list: EnvironmentList;
    try {
      const { body } = await ctx.k8sCustomObjects.listClusterCustomObject(
        ENVIRONMENT_GROUP,
        ENVIRONMENT_VERSION,
        ENVIRONMENT_PLURAL,
      );
      list = body as unknown as EnvironmentList;
    } catch (err) {
      throw k8sErrorToTRPC(err, { fallback: "Failed to list environments" });
    }

    const memberCounts = await prisma.member.groupBy({
      by: ["organizationId"],
      where: { organizationId: { in: envRecords.map((e) => e.orgId) } },
      _count: { id: true },
    });
    const countByOrg = Object.fromEntries(
      memberCounts.map((m) => [m.organizationId, m._count.id]),
    );

    return (list.items ?? [])
      .filter((item) => userEnvNames.has(item.metadata.name))
      .map((item) => {
        const orgId = orgIdByEnv[item.metadata.name];
        return {
          name: item.metadata.name,
          ownerEmail: item.spec.ownerEmail,
          phase: item.status?.phase ?? "Unknown",
          namespaceName: item.status?.namespaceName ?? "",
          createdAt: item.metadata.creationTimestamp,
          memberCount: orgId ? (countByOrg[orgId] ?? 0) : 0,
          myRole: orgId ? (roleByOrgId[orgId] ?? "member") : "member",
          orgId: orgId ?? null,
        };
      });
  }),

  create: protectedProcedure
    .input(
      z.object({
        name: z
          .string()
          .min(2)
          .max(40)
          .regex(
            /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/,
            "Lowercase alphanumeric and hyphens only, no leading/trailing hyphens",
          ),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const ownerEmail = ctx.session.user.email;

      const existing = await prisma.environment.findUnique({
        where: { envName: input.name },
      });
      if (existing) {
        throw new TRPCError({
          code: "CONFLICT",
          message: `Environment "${input.name}" already exists`,
        });
      }

      // The cluster-scoped Environment CR is created here, BEFORE the DB
      // transaction below — it cannot be inside it (a tRPC/Prisma transaction
      // can't roll back a K8s apiserver write). That gap is handled two ways:
      //  - AlreadyExists is treated as a possible *orphan* (CR with no DB row,
      //    left behind by an earlier failed create) and adopted, not hard-failed.
      //  - If the DB transaction fails, the CR we just created is deleted as a
      //    compensating action so the name doesn't become permanently stuck.
      try {
        await ctx.k8sCustomObjects.createClusterCustomObject(
          ENVIRONMENT_GROUP,
          ENVIRONMENT_VERSION,
          ENVIRONMENT_PLURAL,
          {
            apiVersion: `${ENVIRONMENT_GROUP}/${ENVIRONMENT_VERSION}`,
            kind: "Environment",
            metadata: { name: input.name },
            spec: { ownerEmail },
          },
        );
      } catch (err) {
        if (!isK8sAlreadyExists(err)) {
          throw k8sErrorToTRPC(err, { fallback: "Failed to create environment in Kubernetes" });
        }
        // The CR exists. GET it and decide: a CR backed by a DB Environment
        // row is a genuine duplicate (CONFLICT); a CR with no DB row is an
        // orphan from an earlier crashed create — adopt it and proceed.
        let crBody: EnvironmentObject;
        try {
          const got = await ctx.k8sCustomObjects.getClusterCustomObject(
            ENVIRONMENT_GROUP,
            ENVIRONMENT_VERSION,
            ENVIRONMENT_PLURAL,
            input.name,
          );
          crBody = got.body as EnvironmentObject;
        } catch (getErr) {
          // CR vanished between create and GET — treat as the original
          // AlreadyExists failure rather than guessing.
          throw k8sErrorToTRPC(getErr, { fallback: "Failed to create environment in Kubernetes" });
        }
        const claimed = await prisma.environment.findUnique({
          where: { envName: input.name },
        });
        if (claimed) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `Environment "${input.name}" already exists`,
          });
        }
        // No DB row → the CR is an orphan. Only adopt it if it was
        // provisioned for THIS caller. A CR whose spec.ownerEmail belongs to
        // someone else is either a concurrent create still racing its own DB
        // transaction or a genuine cross-user orphan — adopting it would make
        // the caller owner of an environment created under another identity,
        // and the original creator's compensating delete could then destroy
        // it. Refuse; an admin can clean up a true cross-user orphan.
        if (crBody.spec?.ownerEmail !== ownerEmail) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `Environment "${input.name}" already exists`,
          });
        }
        // Orphan provisioned for this caller → fall through and create the
        // DB rows to adopt it.
      }

      // K8s CR is already created (or adopted) above. Wrap the DB writes in a
      // single transaction so a mid-sequence failure can't leave an orphan org
      // without a Member or Environment row (which the tenancy gate would
      // then refuse to scope queries against). If the transaction throws, the
      // CR is deleted below so the env name stays claimable.
      const orgId = randomUUID();
      try {
        await prisma.$transaction([
          prisma.organization.create({
            data: { id: orgId, name: input.name, slug: input.name },
          }),
          prisma.member.create({
            data: {
              id: randomUUID(),
              organizationId: orgId,
              userId: ctx.session.user.id,
              role: "owner",
            },
          }),
          prisma.environment.create({ data: { envName: input.name, orgId } }),
        ]);
      } catch (dbErr) {
        // Compensating delete: the CR has no backing DB row, so leaving it
        // would orphan a provisioned namespace and permanently block the
        // name. Best-effort — log if cleanup itself fails so an operator can
        // remove the CR by hand.
        try {
          await ctx.k8sCustomObjects.deleteClusterCustomObject(
            ENVIRONMENT_GROUP,
            ENVIRONMENT_VERSION,
            ENVIRONMENT_PLURAL,
            input.name,
          );
        } catch (cleanupErr) {
          if (!isK8sNotFound(cleanupErr)) {
            console.error("[environments] orphan CR cleanup failed after DB error", {
              envName: input.name,
              err: (cleanupErr as Error).message,
            });
          }
        }
        throw dbErr;
      }

      // writeAudit stays out of the transaction on purpose: it's best-effort
      // and swallows DB errors so a flaky audit insert can't undo the env.
      await writeAudit({
        userId: ctx.session.user.id,
        organizationId: orgId,
        action: AUDIT_ACTIONS.envCreate,
        resourceId: input.name,
        metadata: { ownerEmail },
      });

      return { name: input.name, ownerEmail };
    }),

  // Intentionally idempotent: safe to call on already-deleted environments.
  delete: protectedProcedure
    .input(z.object({ name: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      await requireMembership(ctx.session.user.id, input.name, ["owner"]);

      try {
        await ctx.k8sCustomObjects.deleteClusterCustomObject(
          ENVIRONMENT_GROUP,
          ENVIRONMENT_VERSION,
          ENVIRONMENT_PLURAL,
          input.name,
        );
      } catch (err) {
        if (!isK8sNotFound(err)) {
          throw k8sErrorToTRPC(err, { fallback: "Failed to delete environment" });
        }
      }

      const env = await prisma.environment.findUnique({ where: { envName: input.name } });
      if (env) {
        // Atomic DB cleanup: members / invitations / org / env all succeed
        // or none do. A partial cleanup would leave dangling rows that
        // shadow a future re-create with the same name.
        await prisma.$transaction([
          prisma.member.deleteMany({ where: { organizationId: env.orgId } }),
          prisma.invitation.deleteMany({ where: { organizationId: env.orgId } }),
          prisma.organization.delete({ where: { id: env.orgId } }),
          prisma.environment.delete({ where: { envName: input.name } }),
        ]);
      }

      await writeAudit({
        userId: ctx.session.user.id,
        organizationId: env?.orgId,
        action: AUDIT_ACTIONS.envDelete,
        resourceId: input.name,
      });

      return { deleted: input.name };
    }),

  listMembers: protectedProcedure
    .input(z.object({ name: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const { env } = await requireMembership(ctx.session.user.id, input.name);

      const members = await prisma.member.findMany({
        where: { organizationId: env.orgId },
        include: { user: { select: { id: true, email: true, name: true } } },
        orderBy: { createdAt: "asc" },
      });

      return members.map((m) => ({
        memberId: m.id,
        userId: m.userId,
        email: m.user.email,
        name: m.user.name,
        role: m.role,
        createdAt: m.createdAt.toISOString(),
      }));
    }),

  addMember: protectedProcedure
    .input(
      z.object({
        name: z.string().min(1),
        email: z.string().email(),
        role: z.enum(["owner", "admin", "member"]).default("member"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { env, member: callerMember } = await requireMembership(ctx.session.user.id, input.name, [
        "owner",
        "admin",
      ]);

      // Only the env owner may grant the owner role. Admins can add members
      // and promote to admin, but cannot hand out the top-level role.
      if (input.role === "owner" && callerMember.role !== "owner") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only the environment owner may assign the owner role",
        });
      }

      const user = await prisma.user.findUnique({ where: { email: input.email } });
      if (!user) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `No user found with email "${input.email}"`,
        });
      }

      const existing = await prisma.member.findFirst({
        where: { organizationId: env.orgId, userId: user.id },
      });
      if (existing) {
        throw new TRPCError({ code: "CONFLICT", message: `${input.email} is already a member` });
      }

      const member = await prisma.member.create({
        data: {
          id: randomUUID(),
          organizationId: env.orgId,
          userId: user.id,
          role: input.role,
        },
        include: { user: { select: { email: true, name: true } } },
      });

      await writeAudit({
        userId: ctx.session.user.id,
        organizationId: env.orgId,
        action: AUDIT_ACTIONS.envMemberAdd,
        resourceId: input.name,
        metadata: { email: input.email, role: input.role },
      });

      return { memberId: member.id, email: member.user.email, role: member.role };
    }),

  removeMember: protectedProcedure
    .input(z.object({ name: z.string().min(1), memberId: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const { env, member: callerMember } = await requireMembership(ctx.session.user.id, input.name, [
        "owner",
        "admin",
      ]);

      const member = await prisma.member.findFirst({
        where: { id: input.memberId, organizationId: env.orgId },
      });
      if (!member) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Member not found in this environment" });
      }

      // Admins may not remove the owner. Only the owner themselves (or another
      // owner, if the platform ever allows multiple) may do that.
      if (member.role === "owner" && callerMember.role !== "owner") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Only the environment owner may remove another owner",
        });
      }

      await prisma.member.delete({ where: { id: input.memberId } });

      await writeAudit({
        userId: ctx.session.user.id,
        organizationId: env.orgId,
        action: AUDIT_ACTIONS.envMemberRemove,
        resourceId: input.name,
        metadata: { memberId: input.memberId },
      });

      return { removed: input.memberId };
    }),

  leaveEnvironment: protectedProcedure
    .input(z.object({ name: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const { env, member } = await requireMembership(ctx.session.user.id, input.name);
      if (member.role === "owner") {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Owner cannot leave. Delete the environment to remove it.",
        });
      }
      await prisma.member.delete({ where: { id: member.id } });
      await writeAudit({
        userId: ctx.session.user.id,
        organizationId: env.orgId,
        action: AUDIT_ACTIONS.envMemberLeave,
        resourceId: input.name,
      });
      return { left: input.name };
    }),

  getStatus: protectedProcedure
    .input(z.object({ name: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      await requireMembership(ctx.session.user.id, input.name);

      try {
        const { body } = await ctx.k8sCustomObjects.getClusterCustomObject(
          ENVIRONMENT_GROUP,
          ENVIRONMENT_VERSION,
          ENVIRONMENT_PLURAL,
          input.name,
        );
        const obj = body as unknown as EnvironmentObject;
        return {
          name: obj.metadata.name,
          phase: obj.status?.phase ?? "Unknown",
          namespaceName: obj.status?.namespaceName ?? "",
          conditions: obj.status?.conditions ?? [],
        };
      } catch (err) {
        throw k8sErrorToTRPC(err, {
          fallback: "Failed to read environment status",
          notFoundMessage: "Environment not found",
        });
      }
    }),
});
