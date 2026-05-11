import prisma from "@devhub/db";
import { TRPCError } from "@trpc/server";
import { randomUUID } from "crypto";
import z from "zod";

import { adminProcedure, protectedProcedure, router } from "../index";
import { DEVENV_GROUP, DEVENV_PLURAL, DEVENV_VERSION } from "../k8s-constants";

interface DevEnvObject {
  metadata: { name: string; creationTimestamp: string };
  spec: { ownerEmail: string };
  status?: {
    phase?: string;
    namespaceName?: string;
    conditions?: Array<{ type: string; status: string }>;
  };
}

interface DevEnvList {
  items: DevEnvObject[];
}

export const environmentsRouter = router({
  listMine: protectedProcedure.query(async ({ ctx }) => {
    const userId = ctx.session.user.id;

    const memberships = await prisma.member.findMany({
      where: { userId },
      select: { organizationId: true, role: true, createdAt: true },
    });

    if (memberships.length === 0) return [];

    const envRecords = await prisma.environment.findMany({
      where: { orgId: { in: memberships.map((m) => m.organizationId) } },
      select: { envName: true, orgId: true },
    });

    const envByOrgId = Object.fromEntries(envRecords.map((e) => [e.orgId, e.envName]));

    return memberships
      .filter((m) => envByOrgId[m.organizationId])
      .map((m) => ({
        envName: envByOrgId[m.organizationId]!,
        role: m.role,
        joinedAt: m.createdAt.toISOString(),
      }));
  }),

  list: adminProcedure.query(async ({ ctx }) => {
    let list: DevEnvList;
    try {
      const { body } = await ctx.k8sCustomObjects.listClusterCustomObject(
        DEVENV_GROUP,
        DEVENV_VERSION,
        DEVENV_PLURAL,
      );
      list = body as unknown as DevEnvList;
    } catch (err) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Failed to list environments",
        cause: err,
      });
    }

    const envRecords = await prisma.environment.findMany({
      select: { envName: true, orgId: true },
    });
    const memberCounts = await prisma.member.groupBy({
      by: ["organizationId"],
      where: { organizationId: { in: envRecords.map((e) => e.orgId) } },
      _count: { id: true },
    });
    const countByOrg = Object.fromEntries(
      memberCounts.map((m) => [m.organizationId, m._count.id]),
    );
    const orgIdByEnv = Object.fromEntries(envRecords.map((e) => [e.envName, e.orgId]));

    return (list.items ?? []).map((item) => {
      const orgId = orgIdByEnv[item.metadata.name];
      return {
        name: item.metadata.name,
        ownerEmail: item.spec.ownerEmail,
        phase: item.status?.phase ?? "Unknown",
        namespaceName: item.status?.namespaceName ?? "",
        createdAt: item.metadata.creationTimestamp,
        memberCount: orgId ? (countByOrg[orgId] ?? 0) : 0,
      };
    });
  }),

  create: adminProcedure
    .input(
      z.object({
        name: z
          .string()
          .min(2)
          .max(40)
          .regex(/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/, "Lowercase alphanumeric and hyphens only, no leading/trailing hyphens"),
        ownerEmail: z.string().email(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const existing = await prisma.environment.findUnique({
        where: { envName: input.name },
      });
      if (existing) {
        throw new TRPCError({
          code: "CONFLICT",
          message: `Environment "${input.name}" already exists`,
        });
      }

      const owner = await prisma.user.findUnique({ where: { email: input.ownerEmail } });
      if (!owner) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `No user found with email "${input.ownerEmail}"`,
        });
      }

      try {
        await ctx.k8sCustomObjects.createClusterCustomObject(
          DEVENV_GROUP,
          DEVENV_VERSION,
          DEVENV_PLURAL,
          {
            apiVersion: `${DEVENV_GROUP}/${DEVENV_VERSION}`,
            kind: "DeveloperEnvironment",
            metadata: { name: input.name },
            spec: { ownerEmail: input.ownerEmail },
          },
        );
      } catch (err) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to create environment in Kubernetes",
          cause: err,
        });
      }

      const orgId = randomUUID();
      await prisma.organization.create({
        data: { id: orgId, name: input.name, slug: input.name },
      });
      await prisma.member.create({
        data: {
          id: randomUUID(),
          organizationId: orgId,
          userId: owner.id,
          role: "owner",
        },
      });
      await prisma.environment.create({ data: { envName: input.name, orgId } });

      await prisma.auditLog.create({
        data: {
          userId: ctx.session.user.id,
          action: "env.create",
          resourceId: input.name,
          metadata: { ownerEmail: input.ownerEmail },
        },
      });

      return { name: input.name, ownerEmail: input.ownerEmail };
    }),

  // Intentionally idempotent: safe to call on already-deleted environments.
  delete: adminProcedure
    .input(z.object({ name: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      try {
        await ctx.k8sCustomObjects.deleteClusterCustomObject(
          DEVENV_GROUP,
          DEVENV_VERSION,
          DEVENV_PLURAL,
          input.name,
        );
      } catch (err: unknown) {
        if ((err as { statusCode?: number }).statusCode !== 404) {
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Failed to delete environment",
            cause: err,
          });
        }
      }

      const env = await prisma.environment.findUnique({ where: { envName: input.name } });
      if (env) {
        await prisma.member.deleteMany({ where: { organizationId: env.orgId } });
        await prisma.invitation.deleteMany({ where: { organizationId: env.orgId } });
        await prisma.organization.delete({ where: { id: env.orgId } });
        await prisma.environment.delete({ where: { envName: input.name } });
      }

      await prisma.auditLog.create({
        data: { userId: ctx.session.user.id, action: "env.delete", resourceId: input.name },
      });

      return { deleted: input.name };
    }),

  listMembers: adminProcedure
    .input(z.object({ name: z.string().min(1) }))
    .query(async ({ input }) => {
      const env = await prisma.environment.findUnique({ where: { envName: input.name } });
      if (!env) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Environment not found" });
      }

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

  addMember: adminProcedure
    .input(
      z.object({
        name: z.string().min(1),
        email: z.string().email(),
        role: z.enum(["owner", "admin", "member"]).default("member"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const env = await prisma.environment.findUnique({ where: { envName: input.name } });
      if (!env) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Environment not found" });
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

      await prisma.auditLog.create({
        data: {
          userId: ctx.session.user.id,
          action: "env.member.add",
          resourceId: input.name,
          metadata: { email: input.email, role: input.role },
        },
      });

      return { memberId: member.id, email: member.user.email, role: member.role };
    }),

  removeMember: adminProcedure
    .input(z.object({ name: z.string().min(1), memberId: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const env = await prisma.environment.findUnique({ where: { envName: input.name } });
      if (!env) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Environment not found" });
      }

      const member = await prisma.member.findFirst({
        where: { id: input.memberId, organizationId: env.orgId },
      });
      if (!member) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Member not found in this environment" });
      }

      await prisma.member.delete({ where: { id: input.memberId } });

      await prisma.auditLog.create({
        data: {
          userId: ctx.session.user.id,
          action: "env.member.remove",
          resourceId: input.name,
          metadata: { memberId: input.memberId },
        },
      });

      return { removed: input.memberId };
    }),

  getStatus: adminProcedure
    .input(z.object({ name: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      try {
        const { body } = await ctx.k8sCustomObjects.getClusterCustomObject(
          DEVENV_GROUP,
          DEVENV_VERSION,
          DEVENV_PLURAL,
          input.name,
        );
        const obj = body as unknown as DevEnvObject;
        return {
          name: obj.metadata.name,
          phase: obj.status?.phase ?? "Unknown",
          namespaceName: obj.status?.namespaceName ?? "",
          conditions: obj.status?.conditions ?? [],
        };
      } catch (err: unknown) {
        if ((err as { statusCode?: number }).statusCode === 404) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Environment not found" });
        }
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", cause: err });
      }
    }),
});
