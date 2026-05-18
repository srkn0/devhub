---
title: Overview
description: How the three layers fit together and what calls what.
sidebar:
  order: 1
---

devhub is a three-layer system inside one Kubernetes cluster, plus the cluster's own API server as the underlying state store.

```
              ┌────────────────────────────────────────────────┐
              │                  cluster                         │
   user      ┌┴─────┐  /api/* + /trpc/*  ┌──────┐    K8s API   ┌─┴─────────┐
   ───────► │  Web   │ ────rewrite─────► │ API   │ ───────────►│ apiserver │
   browser  │ Next.js│  same-origin      │ Hono  │             │  (etcd)   │
            └────────┘                    └──┬───┘             └─┬─────────┘
                          Better-Auth         │                   │ CRD
                          session cookies    DB                   │ events
                                            ┌▼──────┐             ▼
                                            │Postgres│         ┌──────────┐
                                            └────────┘         │ Operator │
                                                               │ Go / cr  │
                                                               └──┬───────┘
                                                                  │
                                                                  ▼
                                                       Deployment / Service /
                                                       PVC / Secret / HTTPRoute
                                                       in the tenant namespace
```

## What each layer does

**Web (`apps/web`, Next.js 16, App Router).** The only thing the user's browser talks to. Server components gate every page on a Better-Auth session via `lib/session-server.ts`. `proxy.ts` rewrites `/api/*` and `/trpc/*` at request time to the in-cluster API service so the browser sees a single origin (no CORS surface).

**API (`apps/server` + `packages/api`, Hono + tRPC).** In-cluster Service. Talks to Postgres for users / orgs / members / audit; talks to the K8s apiserver for CRs. Every mutation goes through `tenantProcedure` or `adminProcedure` in `packages/api/src/index.ts`, which re-checks org membership / admin role on every call (defence in depth against revoked-member-with-live-cookie). All K8s errors normalised at the boundary via `packages/api/src/lib/k8s-errors.ts`.

**Operator (`apps/operator`, Go + controller-runtime).** Watches the four CRDs and reconciles real K8s resources. Four reconcilers in `internal/controller/`: `developerenvironment_controller.go`, `apptemplate_controller.go`, `appinstance_controller.go`, `workspace_controller.go`. The operator owns subresources via OwnerReferences so K8s garbage-collects them on parent delete; the only exception is Helm-source `AppInstance` resources, where the Helm SDK manages its own bookkeeping (see [reconciliation model](/architecture/reconciliation-model/)).

## A sequence: deploying a Postgres

```
user clicks "Deploy"     /trpc/appInstance.create    tRPC handler
       │                          │                        │
       ▼                          ▼                        ▼
  React mutation ─────────►  Hono server  ─────►  validate input (Zod)
                                                  enforceQuota (count + cap)
                                                  k8sCustomObjects.create
                                                        │
                                                        ▼
                                                  AppInstance CR
                                                  written to etcd
                                                        │
                                            watch event │
                                                        ▼
                                                  Operator's AppInstance
                                                  reconciler fires
                                                        │
                                            dispatch by source type
                                                        │
                                                        ▼
                                              templates.BuildResources()
                                                  returns Deployment + Service + PVC + Secret
                                                        │
                                                        ▼
                                              applyObjects() — CreateOrUpdate
                                              with owner ref on each
                                                        │
                                            deferred status patch on return
                                                        │
                                                        ▼
                                                  status.phase = Provisioning
                                                  conditions[Ready] = False
                                                        │
                            ...kubelet schedules pod, replica becomes ready...
                                                        │
                                              Owns(&Deployment) watch fires
                                                        │
                                                        ▼
                                              reconcile re-runs
                                              readyFn() → true
                                              status.phase = Ready
                                              conditions[Ready] = True
                                              status.URL set if expose != nil
                                                        │
                                              UI re-polls (refetchInterval
                                              tightens during Provisioning)
                                                        │
                                                        ▼
                                                  user sees Ready
```

## Why the layers don't talk back

There's no API-→-operator RPC. The operator only watches the K8s apiserver for CRs. That gives us:

- **Replayability.** Delete the operator pod, the next one rebuilds state by re-listing CRs and resyncing — no per-instance bookkeeping to migrate.
- **A clean upgrade story.** Operator changes don't require the API to be in lock-step; if the operator is rolling, in-flight `AppInstance` create requests still write the CR successfully, and the new operator picks them up.
- **One source of truth.** The API never has to ask "is this still real?" — it just lists CRs.

The cost is latency. A `POST /trpc/appInstance.create` returns as soon as the CR is in etcd; the actual pod isn't running yet. The UI surfaces this via `status.phase = Provisioning` and an adaptive `refetchInterval` (5s while anything is provisioning, 30s otherwise — see `apps/web/src/utils/trpc.ts`).
