---
title: Multi-tenancy
description: How tenants are isolated — namespace per environment, NetworkPolicy, ResourceQuota, RBAC, and where the model is loose.
sidebar:
  order: 4
---

A "tenant" in devhub is a `Environment` CR. It maps 1:1 to a Better-Auth `organization`. Membership in the org grants access to the environment, with `owner` / `admin` / `member` role gates enforced both at the API (`tenantProcedure` in `packages/api/src/lib/tenancy.ts`) and at the data layer (Prisma queries scoped by `organizationId`).

## A tenant namespace from above

```mermaid
flowchart LR
    subgraph admin["admin namespace"]
        GW["Gateway<br/>(Traefik / Envoy)"]
    end

    subgraph other["devhub-other (another tenant)"]
        other_pg["postgres pod"]
    end

    subgraph tenant["devhub-alice (Alice's Environment)"]
        WS["workspace pod<br/>(vscode-server)"]
        PG["postgres AppInstance<br/>(Deployment + Service)"]
        APP["nginx AppInstance<br/>(Deployment + Service + HTTPRoute)"]

        NP["NetworkPolicy<br/>devhub-env-policy"]
        RQ["ResourceQuota<br/>devhub-env-quota"]
        LR["LimitRange<br/>devhub-env-defaults"]
    end

    user(["Alice's browser"])
    internet(("Internet"))
    imds[["169.254.169.254<br/>cloud metadata"]]

    user -->|HTTPS, wildcard cert| GW
    GW -->|HTTPRoute parentRef<br/>cross-namespace| APP
    WS -->|same-ns DNS<br/>'psql -h postgres'| PG
    WS -.->|"DNS resolves"| other_pg
    WS -.->|"TCP blocked (RFC1918 except)"| other_pg
    WS -->|"git, apt, pip<br/>any port"| internet
    WS -.->|"blocked (169.254/16 except)"| imds

    classDef tenant fill:#eef,stroke:#446,color:#000
    classDef ctrl fill:#ffd,stroke:#a82,color:#000
    classDef ext fill:#fff,stroke:#888,color:#000
    classDef warn fill:#fee,stroke:#a44,color:#000
    class WS,PG,APP tenant
    class NP,RQ,LR ctrl
    class user,internet,GW,other_pg ext
    class imds warn
```

Solid arrows reach their target; dotted arrows are blocked by the NetworkPolicy.

## What isolation buys you

Per tenant, the operator provisions:

- A **Namespace** `devhub-<envName>`. Everything the tenant deploys lives here.
- A **NetworkPolicy** (`devhub-env-policy`) — egress-only, three allow rules; everything not matched is denied:
  - **DNS** to anywhere on UDP/TCP 53. Works with regular CoreDNS (cluster service IP), NodeLocal DNSCache (link-local IP, host-network DaemonSet — pod-network selectors miss it), or external resolvers. DNS resolution itself is allowed for any name; the *traffic* to the resolved IP is gated by the two rules below.
  - **Same-namespace pod-to-pod** via `podSelector: {}`. Workspace ↔ sibling AppInstance (`psql -h postgres`).
  - **Public internet** via `ipBlock: 0.0.0.0/0` with RFC1918 + 169.254/16 in `except`. Developers can `git clone`, `apt-get update`, `pip install`, talk to any external service on any port. The carve-out is what gives the cross-namespace isolation: every common K8s install puts pod + service CIDR inside RFC1918, so the rule covers them by absence.
  - **Implicit deny**: cross-namespace pod traffic (other tenants), the apiserver, every ClusterIP service in any other namespace, the cloud metadata endpoint (`169.254.169.254`). Notably, DNS to `foo.other-ns.svc.cluster.local` resolves and returns the Service IP — but a TCP connect to that IP times out. That's by design; resolution is cheap and gives developers a clear "I can see this but can't reach it" signal.
  - **Ingress** is unrestricted so kubelet probes and the cluster's ingress controller / Gateway can reach pods directly.
- A **ResourceQuota** (`devhub-env-quota`) capping `limits.cpu` / `limits.memory` / `requests.storage` / `pods`. Every container the tenant spawns must declare `limits.cpu` and `limits.memory` (otherwise admission rejects), so a runaway pod can't starve the cluster.
- A **LimitRange** (`devhub-env-defaults`) supplying per-container `default` + `defaultRequest` for cpu/memory. Pairs with the quota: charts that ship without explicit resources still satisfy the quota's "must declare limits" rule because admission stamps them with the LimitRange defaults first.

Source: `apps/operator/internal/controller/environment_resources.go`.

### The quota ↔ LimitRange pairing

The two work as a pair. Drop either and the model breaks:

- Quota alone, no LimitRange: any chart that ships without explicit container resources (most public Helm charts) fails admission with `must specify limits.cpu for: <container>` — visible as `kubectl describe replicaset` showing repeated `FailedCreate` events. The Deployment exists, the ReplicaSet exists, but no pod ever schedules. The custom-source builder works around this by calling `ApplyBaselineHardening` on every container it generates; Helm and manifest sources bypass that path, which is why the LimitRange is the actual safety net.
- LimitRange alone, no quota: per-pod sensible defaults but no env-wide ceiling, so one tenant can fill a node.

Defaults baked into the operator (`internal/controller/environment_resources.go`):

| Knob | Default | What it caps / sets |
|---|---|---|
| `cpu` | `8` | `ResourceQuota.spec.hard.limits.cpu` — env-wide |
| `memory` | `16Gi` | `ResourceQuota.spec.hard.limits.memory` — env-wide |
| `defaultCpu` | `500m` | `LimitRange.spec.limits[0].default.cpu` and `defaultRequest.cpu` |
| `defaultMemory` | `512Mi` | `LimitRange.spec.limits[0].default.memory` and `defaultRequest.memory` |
| storage | `100Gi` | `ResourceQuota.spec.hard.requests.storage` — env-wide |
| pods | `30` | `ResourceQuota.spec.hard.pods` — env-wide |

The first four are admin-overridable per-environment via `spec.resources` on the `Environment` CR — the `/admin/environments/<name>` UI surfaces them as a form, empty input keeps the default. Storage and pod-count stay hard-coded. The intent is "the four knobs that teams actually ask to bump"; everything else defers to a future tier-based scheme.

Source of truth for overrides is the CR's `spec.resources` block — the operator reconciles the LimitRange + ResourceQuota directly from that. The API mutation (`admin.environment.setQuota`) writes both Prisma (for the two count caps) and the CR (for the four resource knobs) in a single round-trip; a blank value sent for any of the four clears the override and falls back to the operator default.

## What it does NOT buy you (yet)

- **Pod Security Standards**: not enforced. Tenants can run privileged containers if the cluster's PSS doesn't reject them. Mitigate at the cluster level by labelling dev namespaces with `pod-security.kubernetes.io/enforce=baseline`.
- **Egress filtering by IP / hostname**: NetworkPolicy can only do CIDR + port. A tenant can `curl https://attacker.example.com` over the allowed 443 egress. If that matters, layer Cilium or Istio policies on top.
- **CPU pinning, NUMA, gpu quotas**: the ResourceQuota only caps total namespace consumption. Per-pod limits keep one container from monopolising, but a tenant who creates 50 pods with the minimum limits still fills the cluster.

For the typical internal-platform use case (trust the developers, contain their accidents), this set of guardrails is calibrated. For a multi-tenant SaaS that needs zero-trust, you'd add a service mesh and run the operator with a webhook that injects extra restrictions on pod create.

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
