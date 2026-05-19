---
title: Multi-tenancy
description: How tenants are isolated — namespace per environment, NetworkPolicy, ResourceQuota, RBAC, and where the model is loose.
sidebar:
  order: 4
---

A tenant in devhub is an Environment CR. It maps 1:1 to a Better-Auth organization.

Membership in the org grants access to the environment. Owner, admin, and member role gates are enforced in two places:

- At the API, in `tenantProcedure` (packages/api/src/lib/tenancy.ts).
- At the data layer, by Prisma queries scoped to `organizationId`.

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

Solid arrows reach their target. Dotted arrows are blocked by the NetworkPolicy.

## What isolation buys you

Per tenant, the operator provisions four cluster-level objects.

### Namespace

Named `devhub-<envName>`. Everything the tenant deploys lives here.

### NetworkPolicy

Egress-only, three allow rules; everything not matched is denied.

- **DNS** to anywhere on UDP/TCP 53. Works with regular CoreDNS, NodeLocal DNSCache (link-local IP, host-network DaemonSet — pod-network selectors miss it), or external resolvers. Resolution is allowed for any name; the *traffic* to the resolved IP is gated by the next two rules.
- **Same-namespace pod-to-pod** via `podSelector: {}`. This is what makes `psql -h postgres` work between a workspace and a sibling AppInstance.
- **Public internet** via `ipBlock: 0.0.0.0/0` with RFC1918 and 169.254/16 in `except`. Developers can `git clone`, `apt-get update`, `pip install` — talk to any external service on any port.

The RFC1918 carve-out is what gives the cross-namespace isolation. Every common Kubernetes install puts pod and service CIDR inside RFC1918, so the rule blocks them by absence.

Implicit denies: cross-namespace pod traffic, the apiserver, every ClusterIP service in any other namespace, the cloud metadata endpoint at 169.254.169.254.

A specific behaviour worth knowing: DNS to `foo.other-ns.svc.cluster.local` resolves and returns the Service IP, but a TCP connect to that IP times out. That's by design. Resolution is cheap and gives developers a clear "I can see this but can't reach it" signal.

Ingress is unrestricted so kubelet probes and the cluster's ingress controller can reach pods directly.

### ResourceQuota

Caps `limits.cpu`, `limits.memory`, `requests.storage`, and pod count. Every container the tenant spawns must declare `limits.cpu` and `limits.memory` or admission rejects it, so a runaway pod can't starve the cluster.

### LimitRange

Per-container `default` and `defaultRequest` for cpu and memory. Pairs with the quota: charts that ship without explicit resources still satisfy the "must declare limits" rule, because admission stamps them with the LimitRange defaults first.

Source for all four: apps/operator/internal/controller/environment_resources.go.

### The quota ↔ LimitRange pairing

The two work as a pair. Drop either and the model breaks.

**Quota alone, no LimitRange.** Any chart that ships without explicit container resources — which is most public Helm charts — fails admission with `must specify limits.cpu for: <container>`. The Deployment exists, the ReplicaSet exists, but no pod ever schedules. Visible as repeated `FailedCreate` events on `kubectl describe replicaset`.

The custom-source builder works around this by calling `ApplyBaselineHardening` on every container it generates. Helm and manifest sources bypass that path, which is why the LimitRange is the actual safety net.

**LimitRange alone, no quota.** Per-pod defaults but no env-wide ceiling. One tenant fills a node.

Defaults baked into the operator:

| Knob | Default | What it caps / sets |
|---|---|---|
| `cpu` | `8` | `ResourceQuota.spec.hard.limits.cpu` — env-wide |
| `memory` | `16Gi` | `ResourceQuota.spec.hard.limits.memory` — env-wide |
| `defaultCpu` | `500m` | `LimitRange.spec.limits[0].default.cpu` and `defaultRequest.cpu` |
| `defaultMemory` | `512Mi` | `LimitRange.spec.limits[0].default.memory` and `defaultRequest.memory` |
| storage | `100Gi` | `ResourceQuota.spec.hard.requests.storage` — env-wide |
| pods | `30` | `ResourceQuota.spec.hard.pods` — env-wide |

The first four are admin-overridable per environment via `spec.resources` on the Environment CR. The `/admin/environments/<name>` UI exposes them as a form; empty input keeps the default.

Storage and pod count stay hard-coded. The intent is "the four knobs teams actually ask to bump"; the rest defers to a future tier-based scheme.

The CR is the source of truth for the overrides. The `admin.environment.setQuota` mutation writes both Prisma (for the two count caps) and the CR (for the four resource knobs) in a single round-trip. A blank value clears the override.

## What it does NOT buy you (yet)

- **Pod Security Standards.** Not enforced. A tenant can run a privileged container if the cluster's PSS doesn't reject it. Mitigate by labelling dev namespaces with `pod-security.kubernetes.io/enforce=baseline`.
- **Egress filtering by hostname.** NetworkPolicy only does CIDR + port. A tenant can `curl https://attacker.example.com` over the allowed 443 egress. Layer Cilium or Istio if that matters.
- **CPU pinning, NUMA, GPU quotas.** The ResourceQuota caps total consumption. Per-pod limits stop one container monopolising, but a tenant who creates 50 pods at the minimum still fills the cluster.

For the internal-platform case — trust the developers, contain their accidents — this is calibrated. Zero-trust multi-tenant SaaS wants a service mesh and an admission webhook on top.

## API-layer enforcement

Kubernetes RBAC is intentionally narrow. The API's ServiceAccount has cluster-wide read/write on devhub CRDs (it has to, because tenant namespaces are dynamic). Tenant-level authorization happens in `tenantProcedure`:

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

Every tRPC mutation that touches Kubernetes passes through `tenantProcedure` or `adminProcedure`. The `namespace` it injects into `ctx` is what every CR call scopes to. There is no path where a user can specify the target namespace directly.

The same logic is exposed as a plain function (`resolveTenant`) for callers outside the tRPC stack. The SSE log endpoint in apps/server/src/index.ts uses it before opening a stream.

## First-user-becomes-admin (and the race)

The first user to sign up gets promoted to platform admin. The promotion happens in a `databaseHooks.user.create.before` hook in packages/auth/src/index.ts.

The naive shape — check the user count, promote if zero — is racy. Two concurrent first-signups both observe `count == 0` and both self-promote. The hook closes the race with a PostgreSQL advisory lock:

```
pg_advisory_xact_lock(4815162342)
```

Run inside `prisma.$transaction`. Concurrent first-signups serialise on the lock; only the first one through sees `count == 0`.

## Quota enforcement at create time

The per-env count quota lives on the Environment row: `maxAppInstances` and `maxWorkspaces`, defaulting to whatever the admin set. `enforceQuota` in packages/api/src/lib/tenancy.ts runs before every `appInstance.create` and `workspace.create`:

1. List the CRs in the tenant namespace.
2. Compare against the cap.
3. Refuse with `FORBIDDEN` if at or over.

If the LIST fails — apiserver hiccup, transient network — `enforceQuota` retries once. If it fails again, it throws `INTERNAL_SERVER_ERROR`. It deliberately does *not* let the write through silently. That pattern was flagged in the audit as a quota-bypass vector: a caller who can DoS the LIST endpoint could otherwise exceed the cap unobserved.
