---
title: Overview
description: How the three layers fit together and what calls what.
sidebar:
  order: 1
---

devhub is a three-layer system inside one Kubernetes cluster, plus the cluster's own API server as the underlying state store.

```mermaid
flowchart LR
    user(["User<br/>browser"])
    subgraph cluster["Kubernetes cluster"]
        web["Web<br/>(Next.js)"]
        api["API<br/>(Hono + tRPC)"]
        pg[("Postgres<br/>users · orgs · audit")]
        apiserver[("apiserver<br/>etcd")]
        op["Operator<br/>(Go · controller-runtime)"]
        tenant["Deployment · Service<br/>PVC · Secret · HTTPRoute<br/>in tenant namespace"]
    end

    user -->|HTTPS| web
    web -->|"/api/* /trpc/*<br/>same-origin rewrite"| api
    api -->|Prisma| pg
    api -->|K8s API| apiserver
    op -->|watches CRDs| apiserver
    op -->|reconciles| tenant

    classDef ext fill:#fff,stroke:#888,color:#000
    classDef svc fill:#eef,stroke:#446,color:#000
    classDef data fill:#efe,stroke:#464,color:#000
    class user ext
    class web,api,op svc
    class pg,apiserver,tenant data
```

## What each layer does

**Web (`apps/web`, Next.js 16, App Router).** The only thing the user's browser talks to. Server components gate every page on a Better-Auth session via `lib/session-server.ts`. `proxy.ts` rewrites `/api/*` and `/trpc/*` at request time to the in-cluster API service so the browser sees a single origin (no CORS surface).

**API (`apps/server` + `packages/api`, Hono + tRPC).** In-cluster Service. Talks to Postgres for users / orgs / members / audit; talks to the K8s apiserver for CRs. Every mutation goes through `tenantProcedure` or `adminProcedure` in `packages/api/src/index.ts`, which re-checks org membership / admin role on every call (defence in depth against revoked-member-with-live-cookie). All K8s errors normalised at the boundary via `packages/api/src/lib/k8s-errors.ts`.

**Operator (`apps/operator`, Go + controller-runtime).** Watches the four CRDs and reconciles real K8s resources. Four reconcilers in `internal/controller/`: `environment_controller.go`, `apptemplate_controller.go`, `appinstance_controller.go`, `workspace_controller.go`. The operator owns subresources via OwnerReferences so K8s garbage-collects them on parent delete; the only exception is Helm-source `AppInstance` resources, where the Helm SDK manages its own bookkeeping (see [reconciliation model](/architecture/reconciliation-model/)).

## A sequence: deploying a Postgres

```mermaid
sequenceDiagram
    actor U as User
    participant W as Web (Next.js)
    participant A as API (Hono + tRPC)
    participant K as apiserver (etcd)
    participant O as Operator
    participant P as Pod (kubelet)

    U->>W: click "Deploy"
    W->>A: POST /trpc/appInstance.create
    A->>A: Zod validate + enforceQuota
    A->>K: create AppInstance CR
    K-->>A: 201 (CR in etcd)
    A-->>W: { name, status: pending }
    W-->>U: row appears, "Provisioning"

    Note over K,O: watch event fires
    K->>O: AppInstance added
    O->>O: dispatch by source type
    O->>O: templates.BuildResources()
    O->>K: CreateOrUpdate Deployment + Service + PVC
    O->>K: status.phase = Provisioning (deferred patch)

    K->>P: schedule pod
    P-->>K: pod Ready
    Note over K,O: Owns(&Deployment) watch fires
    K->>O: Deployment changed
    O->>O: readyFn() → true
    O->>K: status.phase = Ready, conditions[Ready] = True

    Note over W: refetchInterval tightens during Provisioning
    W->>A: GET /trpc/appInstance.list
    A->>K: list AppInstances
    K-->>A: items[]
    A-->>W: { name, status: Ready, url }
    W-->>U: row flips to Ready
```

## Why the layers don't talk back

There's no API-→-operator RPC. The operator only watches the K8s apiserver for CRs. That gives us:

- **Replayability.** Delete the operator pod, the next one rebuilds state by re-listing CRs and resyncing — no per-instance bookkeeping to migrate.
- **A clean upgrade story.** Operator changes don't require the API to be in lock-step; if the operator is rolling, in-flight `AppInstance` create requests still write the CR successfully, and the new operator picks them up.
- **One source of truth.** The API never has to ask "is this still real?" — it just lists CRs.

The cost is latency. A `POST /trpc/appInstance.create` returns as soon as the CR is in etcd; the actual pod isn't running yet. The UI surfaces this via `status.phase = Provisioning` and an adaptive `refetchInterval` (5s while anything is provisioning, 30s otherwise — see `apps/web/src/utils/trpc.ts`).
