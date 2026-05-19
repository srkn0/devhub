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

### Web (apps/web)

Next.js 16, App Router. The only thing the user's browser talks to.

Server components gate every page on a Better-Auth session. The proxy in apps/web/proxy.ts rewrites `/api/*` and `/trpc/*` to the in-cluster API service at request time, so the browser sees a single origin and there's no CORS surface to manage.

### API (apps/server + packages/api)

Hono + tRPC, running as an in-cluster Service. Two backends:

- **Postgres** via Prisma — users, orgs, members, audit log.
- **Kubernetes apiserver** for all the custom resources.

Every mutation goes through `tenantProcedure` or `adminProcedure`. Both re-check the caller's org membership or admin role on every call — defence in depth against a revoked-member cookie that hasn't expired yet.

Kubernetes errors are normalised at the boundary in packages/api/src/lib/k8s-errors.ts, so the UI sees `NOT_FOUND` / `FORBIDDEN` / `CONFLICT` and not raw apiserver shapes.

### Operator (apps/operator)

Go + controller-runtime. Watches the four CRDs and reconciles real Kubernetes resources. Four reconcilers, one per CRD, in apps/operator/internal/controller/.

The operator owns its subresources via OwnerReferences, so Kubernetes garbage-collects them on parent delete. The one exception is Helm-source AppInstances — the Helm SDK keeps its own bookkeeping there. See the [reconciliation model](/architecture/reconciliation-model/) for why.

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

There's no API-to-operator RPC. The operator only watches the apiserver. Three things this buys us:

- **Replayability.** Delete the operator pod and the next one rebuilds its state by re-listing the CRs. No per-instance bookkeeping to migrate.
- **Clean upgrades.** The operator and the API don't need to be in lock-step. While the operator is rolling, the API can still accept create requests — the new operator picks them up from the watch when it comes online.
- **One source of truth.** The API never asks "is this still real?" It just lists CRs.

The cost is latency. `POST /trpc/appInstance.create` returns as soon as the CR is in etcd; the pod isn't running yet. The UI handles this by setting `status.phase = Provisioning` immediately and polling more often while anything is provisioning — 5 seconds during, 30 seconds when idle. See apps/web/src/utils/trpc.ts.
