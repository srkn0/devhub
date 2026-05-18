import prisma from "@devhub/db";
import { TRPCError } from "@trpc/server";
import z from "zod";

import { adminProcedure, router } from "../index";
import {
  APPINSTANCE_PLURAL,
  DEVENV_GROUP,
  DEVENV_VERSION,
  DEVENV_PLURAL,
  WORKSPACE_PLURAL,
} from "../k8s-constants";
import { writeAudit } from "../lib/audit";
import { isK8sNotFound, k8sErrorToTRPC } from "../lib/k8s-errors";
import { cuid, k8sName } from "../lib/k8s-names";

const ROLE_VALUES = ["admin", "user"] as const;

// All dev-environment namespaces follow `devhub-<envName>` (set by the
// operator's DeveloperEnvironment reconciler at developerenvironment_resources.go).
// Keep this single source so the admin routes never drift from the operator.
function namespaceForEnv(envName: string): string {
  return `devhub-${envName}`;
}

// Counts the items in a cluster-scoped CR list response. The k8s client
// types `body` as `unknown`, so we narrow defensively.
function countCRItems(body: unknown): number {
  if (typeof body !== "object" || body === null) return 0;
  const items = (body as { items?: unknown }).items;
  return Array.isArray(items) ? items.length : 0;
}

const usersRouter = router({
  // Paginated user listing. BetterAuth's admin plugin exposes an equivalent
  // HTTP endpoint, but going through Prisma directly avoids forwarding
  // session headers and gives full control over the projected columns.
  list: adminProcedure
    .input(
      z.object({
        limit: z.number().int().min(1).max(200).default(50),
        offset: z.number().int().min(0).default(0),
        search: z.string().optional(),
      }),
    )
    .query(async ({ input }) => {
      const where = input.search
        ? {
            OR: [
              { email: { contains: input.search, mode: "insensitive" as const } },
              { name: { contains: input.search, mode: "insensitive" as const } },
            ],
          }
        : {};
      const [items, total] = await Promise.all([
        prisma.user.findMany({
          where,
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
            banned: true,
            banReason: true,
            banExpires: true,
            createdAt: true,
            _count: { select: { members: true, sessions: true } },
          },
          orderBy: { createdAt: "asc" },
          take: input.limit,
          skip: input.offset,
        }),
        prisma.user.count({ where }),
      ]);
      return { items, total };
    }),

  setRole: adminProcedure
    .input(z.object({ userId: cuid("userId"), role: z.enum(ROLE_VALUES) }))
    .mutation(async ({ ctx, input }) => {
      // Admins can't change their own role. The intended workflow is "ask
      // another admin to demote you" — that way the platform can't end up
      // in a state where the acting admin accidentally clicks themselves
      // out of admin and then loses access to /admin/users to recover.
      if (input.userId === ctx.session.user.id) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Cannot change your own role — ask another admin",
        });
      }
      // Belt-and-suspenders: even if self-edit were allowed, refuse a
      // demotion that would leave zero admins. Counts current admins
      // excluding the target.
      if (input.role !== "admin") {
        const otherAdmins = await prisma.user.count({
          where: { role: "admin", id: { not: input.userId } },
        });
        if (otherAdmins === 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Cannot demote the last admin",
          });
        }
      }
      await prisma.user.update({
        where: { id: input.userId },
        data: { role: input.role },
      });
      await writeAudit({
        userId: ctx.session.user.id,
        action: "admin.user.setRole",
        resourceId: input.userId,
        metadata: { role: input.role },
      });
      return { ok: true as const };
    }),

  setBan: adminProcedure
    .input(
      z.object({
        userId: cuid("userId"),
        banned: z.boolean(),
        reason: z.string().max(500).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.userId === ctx.session.user.id) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot ban yourself" });
      }
      await prisma.user.update({
        where: { id: input.userId },
        data: {
          banned: input.banned,
          banReason: input.banned ? (input.reason ?? null) : null,
          banExpires: null,
        },
      });
      if (input.banned) {
        // Banned user keeps no foothold — terminate every active session.
        await prisma.session.deleteMany({ where: { userId: input.userId } });
      }
      await writeAudit({
        userId: ctx.session.user.id,
        action: input.banned ? "admin.user.ban" : "admin.user.unban",
        resourceId: input.userId,
        metadata: input.reason ? { reason: input.reason } : undefined,
      });
      return { ok: true as const };
    }),

  delete: adminProcedure
    .input(z.object({ userId: cuid("userId") }))
    .mutation(async ({ ctx, input }) => {
      if (input.userId === ctx.session.user.id) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Cannot delete yourself" });
      }
      // Cascade is handled by the schema's foreign-key onDelete clauses
      // (sessions, accounts, members, invitations, audit logs). We don't
      // delete the K8s namespaces here — an admin who needs to also tear
      // down a user's environments should delete those CRs first.
      await prisma.user.delete({ where: { id: input.userId } });
      await writeAudit({
        userId: ctx.session.user.id,
        action: "admin.user.delete",
        resourceId: input.userId,
      });
      return { ok: true as const };
    }),

  // Drill-down: profile + every environment the user is a member of, with
  // the role + the env's quota for context. Audit log filtered to the user
  // is fetched in a second query (limited to the most recent N actions to
  // keep the response bounded).
  getById: adminProcedure
    .input(z.object({ userId: cuid("userId") }))
    .query(async ({ input }) => {
      const user = await prisma.user.findUnique({
        where: { id: input.userId },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          banned: true,
          banReason: true,
          banExpires: true,
          emailVerified: true,
          createdAt: true,
          updatedAt: true,
        },
      });
      if (!user) {
        throw new TRPCError({ code: "NOT_FOUND", message: "User not found" });
      }
      const memberships = await prisma.member.findMany({
        where: { userId: input.userId },
        select: {
          id: true,
          role: true,
          createdAt: true,
          organizationId: true,
        },
        orderBy: { createdAt: "asc" },
      });
      const orgIds = memberships.map((m) => m.organizationId);
      const [orgs, envs, recentAudit] = await Promise.all([
        prisma.organization.findMany({
          where: { id: { in: orgIds } },
          select: { id: true, name: true },
        }),
        prisma.environment.findMany({
          where: { orgId: { in: orgIds } },
          select: { envName: true, orgId: true, maxAppInstances: true, maxWorkspaces: true },
        }),
        prisma.auditLog.findMany({
          where: { userId: input.userId },
          orderBy: { createdAt: "desc" },
          take: 30,
          select: {
            id: true,
            action: true,
            resourceId: true,
            organizationId: true,
            createdAt: true,
          },
        }),
      ]);
      const orgById = new Map(orgs.map((o) => [o.id, o]));
      const envByOrg = new Map(envs.map((e) => [e.orgId, e]));
      return {
        user,
        memberships: memberships.map((m) => {
          const env = envByOrg.get(m.organizationId);
          return {
            id: m.id,
            role: m.role,
            joinedAt: m.createdAt,
            orgName: orgById.get(m.organizationId)?.name ?? "",
            envName: env?.envName ?? null,
            maxAppInstances: env?.maxAppInstances ?? null,
            maxWorkspaces: env?.maxWorkspaces ?? null,
          };
        }),
        recentAudit,
      };
    }),
});

const environmentsRouter = router({
  // Cluster-wide environment list (every org, every member). Cross-references
  // the K8s DeveloperEnvironment CR for the runtime status, falling back
  // gracefully if a CR was deleted out-of-band.
  //
  // Environment has no Prisma-level relation to Organization (the link is
  // logical, via orgId), so the org info is fetched in a second query and
  // joined in-memory. Both queries are bounded by the same orderBy.
  listAll: adminProcedure.query(async ({ ctx }) => {
    const envs = await prisma.environment.findMany({
      orderBy: { createdAt: "desc" },
    });
    if (envs.length === 0) return [];

    const orgIds = envs.map((e) => e.orgId);
    const [orgs, memberCounts] = await Promise.all([
      prisma.organization.findMany({
        where: { id: { in: orgIds } },
        select: { id: true, name: true, slug: true },
      }),
      prisma.member.groupBy({
        by: ["organizationId"],
        where: { organizationId: { in: orgIds } },
        _count: { _all: true },
      }),
    ]);
    const orgById = new Map(orgs.map((o) => [o.id, o]));
    const memberCountByOrg = new Map(memberCounts.map((m) => [m.organizationId, m._count._all]));

    // Best-effort: read all DeveloperEnvironment CRs and join phase + ns by
    // metadata.name. Single LIST instead of N GETs.
    let crIndex: Record<string, { phase?: string; namespace?: string }> = {};
    try {
      const { body } = await ctx.k8sCustomObjects.listClusterCustomObject(
        DEVENV_GROUP, DEVENV_VERSION, DEVENV_PLURAL,
      );
      const items = (body as { items?: Array<{ metadata?: { name?: string }; status?: { phase?: string; namespaceName?: string } }> }).items ?? [];
      for (const it of items) {
        const name = it.metadata?.name;
        if (!name) continue;
        crIndex[name] = {
          phase: it.status?.phase,
          namespace: it.status?.namespaceName,
        };
      }
    } catch (err) {
      // CR list failures shouldn't block the DB-level overview, but log
      // so RBAC drift or apiserver hiccups surface in operator logs.
      console.error("[admin.environments.listAll] CR list failed", {
        err: (err as Error).message,
      });
      crIndex = {};
    }

    return envs.map((e) => ({
      envName: e.envName,
      orgId: e.orgId,
      orgName: orgById.get(e.orgId)?.name ?? e.envName,
      memberCount: memberCountByOrg.get(e.orgId) ?? 0,
      maxAppInstances: e.maxAppInstances,
      maxWorkspaces: e.maxWorkspaces,
      createdAt: e.createdAt,
      phase: crIndex[e.envName]?.phase,
      namespace: crIndex[e.envName]?.namespace,
    }));
  }),

  // Drill-down: full state of one environment — members, every owned
  // AppInstance + Workspace CR in the env's namespace, recent audit
  // filtered to the org.
  getByName: adminProcedure
    .input(z.object({ envName: k8sName("envName") }))
    .query(async ({ ctx, input }) => {
      const env = await prisma.environment.findUnique({
        where: { envName: input.envName },
      });
      if (!env) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Environment not found" });
      }
      const [org, members, recentAudit] = await Promise.all([
        prisma.organization.findUnique({
          where: { id: env.orgId },
          select: { id: true, name: true, slug: true, createdAt: true },
        }),
        prisma.member.findMany({
          where: { organizationId: env.orgId },
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            role: true,
            createdAt: true,
            user: { select: { id: true, name: true, email: true, role: true, banned: true } },
          },
        }),
        prisma.auditLog.findMany({
          where: { organizationId: env.orgId },
          orderBy: { createdAt: "desc" },
          take: 30,
          select: { id: true, userId: true, action: true, resourceId: true, createdAt: true },
        }),
      ]);

      // CR-level reads — phase + ns from the DeveloperEnvironment CR, plus
      // every AppInstance/Workspace in the env's namespace. Each block is
      // independently fallible so a missing K8s permission downgrades the
      // affected section to "—" rather than blowing up the whole page.
      let phase: string | undefined;
      let namespace: string | undefined;
      try {
        const { body } = await ctx.k8sCustomObjects.getClusterCustomObject(
          DEVENV_GROUP, DEVENV_VERSION, DEVENV_PLURAL, env.envName,
        );
        const cr = body as { status?: { phase?: string; namespaceName?: string } };
        phase = cr.status?.phase;
        namespace = cr.status?.namespaceName;
      } catch (err) {
        // Best-effort: the env may be DB-only (CR was deleted) or apiserver
        // hiccupped. Don't block the page, but surface the cause.
        if (!isK8sNotFound(err)) {
          console.error("[admin.environments.getByName] DevEnv CR get failed", {
            envName: env.envName,
            err: (err as Error).message,
          });
        }
      }

      interface NamespacedItem {
        metadata?: { name?: string; creationTimestamp?: string };
        spec?: { templateRef?: string };
        status?: { phase?: string; ready?: boolean; url?: string };
      }
      async function listInNs(plural: string): Promise<NamespacedItem[]> {
        if (!namespace) return [];
        try {
          const { body } = await ctx.k8sCustomObjects.listNamespacedCustomObject(
            DEVENV_GROUP, DEVENV_VERSION, namespace, plural,
          );
          return ((body as { items?: NamespacedItem[] }).items ?? []);
        } catch (err) {
          console.error("[admin.environments.getByName] CR list failed", {
            namespace,
            plural,
            err: (err as Error).message,
          });
          return [];
        }
      }
      const [appInstanceItems, workspaceItems] = await Promise.all([
        listInNs(APPINSTANCE_PLURAL),
        listInNs(WORKSPACE_PLURAL),
      ]);
      const appInstances = appInstanceItems.map((it) => ({
        name: it.metadata?.name ?? "",
        templateRef: it.spec?.templateRef ?? "",
        phase: it.status?.phase ?? "",
        ready: !!it.status?.ready,
        url: it.status?.url ?? "",
        createdAt: it.metadata?.creationTimestamp ?? "",
      }));
      const workspaces = workspaceItems.map((it) => ({
        name: it.metadata?.name ?? "",
        phase: it.status?.phase ?? "",
        ready: !!it.status?.ready,
        url: it.status?.url ?? "",
        createdAt: it.metadata?.creationTimestamp ?? "",
      }));

      return {
        envName: env.envName,
        orgId: env.orgId,
        orgName: org?.name ?? env.envName,
        orgSlug: org?.slug ?? null,
        createdAt: env.createdAt,
        maxAppInstances: env.maxAppInstances,
        maxWorkspaces: env.maxWorkspaces,
        phase,
        namespace,
        members: members.map((m) => ({
          memberId: m.id,
          role: m.role,
          joinedAt: m.createdAt,
          userId: m.user.id,
          name: m.user.name,
          email: m.user.email,
          platformRole: m.user.role,
          banned: !!m.user.banned,
        })),
        appInstances,
        workspaces,
        recentAudit,
      };
    }),

  // Admin-side delete. Differs from environment.delete in two ways:
  //   1. No membership gate — admins can delete any env, including those
  //      they don't belong to (clean-up after another owner abandons one).
  //   2. Fully idempotent at both the CR and DB layer — survives partial
  //      states left by previous failed deletes or out-of-band kubectl
  //      operations, so orphan DB rows can always be reconciled.
  // The order is: CR first, then DB. CR delete failures other than
  // NotFound abort the run (so a permissions issue is visible instead of
  // silently dropping the DB row while the CR + its namespace stick around).
  delete: adminProcedure
    .input(z.object({ envName: k8sName("envName") }))
    .mutation(async ({ ctx, input }) => {
      // 1. Fetch env first (we may need orgId for the DB cleanup).
      const env = await prisma.environment.findUnique({
        where: { envName: input.envName },
      });

      // 2. Delete the CR. NotFound is acceptable — it might already be
      //    gone (kubectl delete from outside, or this is a retry).
      try {
        await ctx.k8sCustomObjects.deleteClusterCustomObject(
          DEVENV_GROUP, DEVENV_VERSION, DEVENV_PLURAL, input.envName,
        );
      } catch (err) {
        if (!isK8sNotFound(err)) {
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: `Failed to delete CR for "${input.envName}": ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      }

      // 3. DB cleanup — child rows first, then env, then organization.
      //    Wrapped in a transaction so a mid-sequence failure can't leave
      //    half-deleted state. The .delete calls are nested in try/catch
      //    on already-deleted rows (admin re-runs are common); deleteMany
      //    is naturally idempotent.
      if (env) {
        try {
          await prisma.$transaction([
            prisma.member.deleteMany({ where: { organizationId: env.orgId } }),
            prisma.invitation.deleteMany({ where: { organizationId: env.orgId } }),
            prisma.environment.delete({ where: { envName: input.envName } }),
            prisma.organization.delete({ where: { id: env.orgId } }),
          ]);
        } catch (err) {
          // Rows may already be gone from a previous partial run — that's
          // RecordNotFound (P2025). Other errors are real.
          const code = (err as { code?: string }).code;
          if (code !== "P2025") {
            throw err;
          }
        }
      }

      await writeAudit({
        userId: ctx.session.user.id,
        organizationId: env?.orgId,
        action: "admin.environment.delete",
        resourceId: input.envName,
      });

      return { deleted: input.envName };
    }),

  setQuota: adminProcedure
    .input(
      z.object({
        envName: k8sName("envName"),
        // 0 or negative disables the cap (unlimited). The enforceQuota helper
        // already treats `cap <= 0` as unlimited.
        maxAppInstances: z.number().int().min(0),
        maxWorkspaces: z.number().int().min(0),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const updated = await prisma.environment.updateMany({
        where: { envName: input.envName },
        data: {
          maxAppInstances: input.maxAppInstances,
          maxWorkspaces: input.maxWorkspaces,
        },
      });
      if (updated.count === 0) {
        throw new TRPCError({ code: "NOT_FOUND", message: `Environment "${input.envName}" not found` });
      }
      await writeAudit({
        userId: ctx.session.user.id,
        action: "admin.environment.setQuota",
        resourceId: input.envName,
        metadata: {
          maxAppInstances: input.maxAppInstances,
          maxWorkspaces: input.maxWorkspaces,
        },
      });
      return { ok: true as const };
    }),
});

const overviewRouter = router({
  // Counts surfaced on /admin. Fans out — DB queries in parallel with the
  // three CR LIST calls. Each branch is independently fallible so a missing
  // K8s permission doesn't blank the whole dashboard.
  stats: adminProcedure.query(async ({ ctx }) => {
    async function safeCRCount(plural: string): Promise<number | null> {
      try {
        const { body } = await ctx.k8sCustomObjects.listClusterCustomObject(
          DEVENV_GROUP, DEVENV_VERSION, plural,
        );
        return countCRItems(body);
      } catch (err) {
        console.error("[admin.overview.stats] CR count failed", {
          plural,
          err: (err as Error).message,
        });
        return null;
      }
    }
    const [userCount, envCount, devenvCount, appinstanceCount, workspaceCount, recentEvents] = await Promise.all([
      prisma.user.count(),
      prisma.environment.count(),
      safeCRCount(DEVENV_PLURAL),
      safeCRCount(APPINSTANCE_PLURAL),
      safeCRCount(WORKSPACE_PLURAL),
      prisma.auditLog.findMany({
        orderBy: { createdAt: "desc" },
        take: 12,
        select: {
          id: true,
          userId: true,
          action: true,
          resourceId: true,
          organizationId: true,
          createdAt: true,
        },
      }),
    ]);
    return {
      users: userCount,
      environments: envCount,
      developerEnvironmentsCR: devenvCount,
      appInstances: appinstanceCount,
      workspaces: workspaceCount,
      recentAudit: recentEvents,
    };
  }),
});

// Shared by instancesRouter + workspacesRouter.
interface NamespacedCR {
  metadata?: {
    name?: string;
    namespace?: string;
    creationTimestamp?: string;
    annotations?: Record<string, string>;
    labels?: Record<string, string>;
  };
  spec?: Record<string, unknown>;
  status?: Record<string, unknown>;
}

// Pulls envName off the K8s namespace (the operator names every dev ns
// `devhub-<envName>`). Returns "" when the prefix doesn't match — those
// rows shouldn't appear in admin listings but we render defensively.
function envNameFromNs(ns: string | undefined): string {
  if (!ns?.startsWith("devhub-")) return "";
  return ns.slice("devhub-".length);
}

// Lists CRs of one plural across every environment namespace by fanning
// out one List per env. Returns the items in deterministic env-creation
// order (most-recent first), and silently skips namespaces where the
// list fails (env CR deleted but DB row lingering, RBAC drift, etc).
async function listAcrossEnvs(
  ctx: { k8sCustomObjects: import("@kubernetes/client-node").CustomObjectsApi },
  plural: string,
): Promise<Array<NamespacedCR & { envName: string }>> {
  const envs = await prisma.environment.findMany({
    orderBy: { createdAt: "desc" },
    select: { envName: true },
  });
  const lists = await Promise.all(
    envs.map(async (env) => {
      try {
        const { body } = await ctx.k8sCustomObjects.listNamespacedCustomObject(
          DEVENV_GROUP, DEVENV_VERSION, namespaceForEnv(env.envName), plural,
        );
        const items = (body as { items?: NamespacedCR[] }).items ?? [];
        return items.map((it) => ({ ...it, envName: env.envName }));
      } catch (err) {
        // env CR deleted but DB row lingering is benign (NotFound); anything
        // else is RBAC drift or an apiserver hiccup worth seeing.
        if (!isK8sNotFound(err)) {
          console.error("[admin.listAcrossEnvs] namespaced CR list failed", {
            envName: env.envName,
            plural,
            err: (err as Error).message,
          });
        }
        return [] as Array<NamespacedCR & { envName: string }>;
      }
    }),
  );
  return lists.flat();
}

const instancesRouter = router({
  // Every AppInstance across every dev env. Joined with envName so the UI
  // can drill back to the env detail. Pod readiness comes from the CR's
  // status.ready — no extra pod-level read.
  listAll: adminProcedure.query(async ({ ctx }) => {
    const items = await listAcrossEnvs(ctx, APPINSTANCE_PLURAL);
    return items.map((it) => ({
      envName: it.envName,
      name: it.metadata?.name ?? "",
      namespace: it.metadata?.namespace ?? "",
      templateRef: (it.spec as { templateRef?: string } | undefined)?.templateRef ?? "",
      phase: (it.status as { phase?: string } | undefined)?.phase ?? "",
      ready: !!(it.status as { ready?: boolean } | undefined)?.ready,
      url: (it.status as { url?: string } | undefined)?.url ?? "",
      createdAt: it.metadata?.creationTimestamp ?? "",
    }));
  }),

  // Detail view — the full CR plus a small audit slice scoped to this
  // resource. Env name is required so admin doesn't need to know the
  // namespace; we map it via namespaceForEnv internally.
  getByEnv: adminProcedure
    .input(z.object({ envName: k8sName("envName"), name: k8sName() }))
    .query(async ({ ctx, input }) => {
      const ns = namespaceForEnv(input.envName);
      let cr: NamespacedCR;
      try {
        const { body } = await ctx.k8sCustomObjects.getNamespacedCustomObject(
          DEVENV_GROUP, DEVENV_VERSION, ns, APPINSTANCE_PLURAL, input.name,
        );
        cr = body as NamespacedCR;
      } catch (err) {
        throw k8sErrorToTRPC(err, {
          fallback: "Failed to read AppInstance",
          notFoundMessage: "AppInstance not found in this environment",
        });
      }

      const recentAudit = await prisma.auditLog.findMany({
        where: { resourceId: input.name, action: { startsWith: "appinstance." } },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: { id: true, userId: true, action: true, createdAt: true },
      });

      const spec = (cr.spec ?? {}) as {
        templateRef?: string;
        storage?: string;
        envOverrides?: Array<{ name: string; value: string }>;
      };
      const status = (cr.status ?? {}) as {
        phase?: string;
        ready?: boolean;
        url?: string;
        credentialsSecret?: string;
        observedGeneration?: number;
        conditions?: Array<{ type: string; status: string; reason?: string; message?: string; lastTransitionTime?: string }>;
      };
      return {
        envName: input.envName,
        namespace: ns,
        name: cr.metadata?.name ?? input.name,
        createdAt: cr.metadata?.creationTimestamp ?? "",
        annotations: cr.metadata?.annotations ?? {},
        spec: {
          templateRef: spec.templateRef ?? "",
          storage: spec.storage ?? "",
          envOverrides: spec.envOverrides ?? [],
        },
        status: {
          phase: status.phase ?? "",
          ready: !!status.ready,
          url: status.url ?? "",
          credentialsSecret: status.credentialsSecret ?? "",
          observedGeneration: status.observedGeneration ?? null,
          conditions: status.conditions ?? [],
        },
        recentAudit,
      };
    }),

  delete: adminProcedure
    .input(z.object({ envName: k8sName("envName"), name: k8sName() }))
    .mutation(async ({ ctx, input }) => {
      const ns = namespaceForEnv(input.envName);
      try {
        await ctx.k8sCustomObjects.deleteNamespacedCustomObject(
          DEVENV_GROUP, DEVENV_VERSION, ns, APPINSTANCE_PLURAL, input.name,
        );
      } catch (err) {
        if (!isK8sNotFound(err)) {
          throw k8sErrorToTRPC(err, { fallback: "Failed to delete AppInstance" });
        }
      }
      await writeAudit({
        userId: ctx.session.user.id,
        action: "admin.appinstance.delete",
        resourceId: input.name,
        metadata: { envName: input.envName },
      });
      return { deleted: input.name };
    }),
});

const workspacesRouter = router({
  listAll: adminProcedure.query(async ({ ctx }) => {
    const items = await listAcrossEnvs(ctx, WORKSPACE_PLURAL);
    return items.map((it) => ({
      envName: it.envName,
      name: it.metadata?.name ?? "",
      namespace: it.metadata?.namespace ?? "",
      phase: (it.status as { phase?: string } | undefined)?.phase ?? "",
      ready: !!(it.status as { ready?: boolean } | undefined)?.ready,
      url: (it.status as { url?: string } | undefined)?.url ?? "",
      createdAt: it.metadata?.creationTimestamp ?? "",
    }));
  }),

  getByEnv: adminProcedure
    .input(z.object({ envName: k8sName("envName"), name: k8sName() }))
    .query(async ({ ctx, input }) => {
      const ns = namespaceForEnv(input.envName);
      let cr: NamespacedCR;
      try {
        const { body } = await ctx.k8sCustomObjects.getNamespacedCustomObject(
          DEVENV_GROUP, DEVENV_VERSION, ns, WORKSPACE_PLURAL, input.name,
        );
        cr = body as NamespacedCR;
      } catch (err) {
        throw k8sErrorToTRPC(err, {
          fallback: "Failed to read Workspace",
          notFoundMessage: "Workspace not found in this environment",
        });
      }

      const recentAudit = await prisma.auditLog.findMany({
        where: { resourceId: input.name, action: { startsWith: "workspace." } },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: { id: true, userId: true, action: true, createdAt: true },
      });

      const spec = (cr.spec ?? {}) as {
        repositories?: Array<{ url: string }>;
        resources?: { cpu?: string; memory?: string };
        sshKeySecretRef?: { name?: string };
      };
      const status = (cr.status ?? {}) as {
        phase?: string;
        ready?: boolean;
        url?: string;
        observedGeneration?: number;
        conditions?: Array<{ type: string; status: string; reason?: string; message?: string; lastTransitionTime?: string }>;
      };
      return {
        envName: input.envName,
        namespace: ns,
        name: cr.metadata?.name ?? input.name,
        createdAt: cr.metadata?.creationTimestamp ?? "",
        annotations: cr.metadata?.annotations ?? {},
        spec: {
          repositories: spec.repositories ?? [],
          resources: spec.resources ?? {},
          sshKeySecretRef: spec.sshKeySecretRef?.name ?? "",
        },
        status: {
          phase: status.phase ?? "",
          ready: !!status.ready,
          url: status.url ?? "",
          observedGeneration: status.observedGeneration ?? null,
          conditions: status.conditions ?? [],
        },
        recentAudit,
      };
    }),

  delete: adminProcedure
    .input(z.object({ envName: k8sName("envName"), name: k8sName() }))
    .mutation(async ({ ctx, input }) => {
      const ns = namespaceForEnv(input.envName);
      try {
        await ctx.k8sCustomObjects.deleteNamespacedCustomObject(
          DEVENV_GROUP, DEVENV_VERSION, ns, WORKSPACE_PLURAL, input.name,
        );
      } catch (err) {
        if (!isK8sNotFound(err)) {
          throw k8sErrorToTRPC(err, { fallback: "Failed to delete Workspace" });
        }
      }
      await writeAudit({
        userId: ctx.session.user.id,
        action: "admin.workspace.delete",
        resourceId: input.name,
        metadata: { envName: input.envName },
      });
      return { deleted: input.name };
    }),
});

// envNameFromNs is exposed here for future use (e.g. log-stream subscriptions
// that receive raw namespace names from operator events). Kept un-prefixed
// since it's an internal helper of this file.
void envNameFromNs;

export const adminRouter = router({
  overview: overviewRouter,
  users: usersRouter,
  environments: environmentsRouter,
  instances: instancesRouter,
  workspaces: workspacesRouter,
});
