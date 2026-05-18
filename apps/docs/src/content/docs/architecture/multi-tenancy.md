---
title: Multi-tenancy
description: How tenants are isolated — namespace per environment, NetworkPolicy, ResourceQuota, RBAC, and where the model is loose.
sidebar:
  order: 4
---

A "tenant" in devhub is a `DeveloperEnvironment` CR. It maps 1:1 to a Better-Auth `organization`. Membership in the org grants access to the environment, with `owner` / `admin` / `member` role gates enforced both at the API (`tenantProcedure` in `packages/api/src/lib/tenancy.ts`) and at the data layer (Prisma queries scoped by `organizationId`).

## What isolation buys you

Per tenant, the operator provisions:

- A **Namespace** `devhub-<envName>`. Everything the tenant deploys lives here.
- A **NetworkPolicy** (`devhub-env-policy`) — egress-only:
  - Allow DNS (cluster `kube-dns`).
  - Allow HTTPS / TCP 443 + 587 + 465 out to the world.
  - Allow same-namespace pod-to-pod (so the workspace can reach its postgres etc.).
  - **Deny** everything else: no cross-namespace traffic, no apiserver access, no metadata-IP egress.
  - Ingress is **unrestricted** so kubelet probes and the cluster's ingress controller / Gateway can reach pods directly.
- A **ResourceQuota** capping `limits.cpu` / `limits.memory` / `requests.storage` / `pods`. Every container the tenant spawns must declare both `requests` and `limits` (otherwise admission rejects), so a runaway pod can't starve the cluster.

Source: `apps/operator/internal/controller/developerenvironment_resources.go`.

## What it does NOT buy you (yet)

- **Pod Security Standards**: not enforced. Tenants can run privileged containers if the cluster's PSS doesn't reject them. Mitigate at the cluster level by labelling dev namespaces with `pod-security.kubernetes.io/enforce=baseline`.
- **Egress filtering by IP / hostname**: NetworkPolicy can only do CIDR + port. A tenant can `curl https://attacker.example.com` over the allowed 443 egress. If that matters, layer Cilium or Istio policies on top.
- **CPU pinning, NUMA, gpu quotas**: the ResourceQuota only caps total namespace consumption. Per-pod limits keep one container from monopolising, but a tenant who creates 50 pods with the minimum limits still fills the cluster.

For the typical "developer environment" use case (trust the developers, contain their accidents), this set of guardrails is calibrated. For a multi-tenant SaaS that needs zero-trust, you'd add a service mesh and run the operator with a webhook that injects extra restrictions on pod create.

## API-layer enforcement

The K8s RBAC story is intentionally narrow: the API server's ServiceAccount has cluster-wide read/write on devhub CRDs (it has to, because tenant namespaces are dynamic), and tenant-level authorization happens in `tenantProcedure`:

```ts
// packages/api/src/lib/tenancy.ts
export const tenantProcedure = protectedProcedure.use(async ({ ctx, next }) => {
  const orgId = getActiveOrgId(ctx.session);
  if (!orgId) throw new TRPCError({ code: "BAD_REQUEST", … });

  // Re-check membership on every call — defence in depth against the case
  // where a member was removed from the org but their session lives on.
  const member = await prisma.member.findFirst({
    where: { userId: ctx.session.user.id, organizationId: orgId },
  });
  if (!member) throw new TRPCError({ code: "FORBIDDEN", … });

  const env = await prisma.environment.findUnique({ where: { orgId } });
  if (!env) throw new TRPCError({ code: "NOT_FOUND", … });

  return next({ ctx: { ...ctx, namespace: `devhub-${env.envName}`, env, member } });
});
```

Every tRPC mutation that touches K8s passes through `tenantProcedure` or `adminProcedure`. The `namespace` it injects into ctx is what every CR call scopes to. There is no path where a user can specify the target namespace directly.

The same logic is exposed as a plain function (`resolveTenant`) for callers outside the tRPC stack — the SSE log endpoint (`apps/server/src/index.ts`) uses it before opening a log stream, with the same three checks.

## First-user-becomes-admin (and the race)

When the first user signs up, they're promoted to platform-`admin` (`packages/auth/src/index.ts` `databaseHooks.user.create.before`). Without a guard, two concurrent first-signups would both observe `count == 0` and both self-promote. The hook runs inside `prisma.$transaction` with a `pg_advisory_xact_lock(4815162342)` so concurrent first-signups serialise on the lock and only the first one through sees `count == 0`.

Source: `packages/auth/src/index.ts`.

## Quota enforcement at create time

The per-env quota lives in the `Environment` row (`maxAppInstances`, `maxWorkspaces` — defaulting to whatever the admin set). `lib/tenancy.ts`'s `enforceQuota` is called before every `appInstance.create` / `workspace.create`:

1. List the CRs in the tenant namespace.
2. Compare against the cap.
3. Refuse with `FORBIDDEN` if at or over.

If the LIST fails (apiserver hiccup), `enforceQuota` retries once and then throws `INTERNAL_SERVER_ERROR` — it specifically does **not** silently let the write through, because the audit flagged that pattern as a quota-bypass vector (a caller who can DoS the LIST endpoint could exceed the cap silently).
