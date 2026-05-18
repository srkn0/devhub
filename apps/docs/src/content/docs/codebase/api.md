---
title: API (apps/server + packages/api)
description: Hono entrypoint, tRPC routers, auth context, K8s error normalization.
sidebar:
  order: 3
---

The API is split across two locations. `apps/server` is the runtime — Hono app, K8s client init, server bootstrap. `packages/api` is the type-safe surface the web consumes — tRPC routers and shared helpers. The split lets the type contract be imported by the web app without dragging the Hono server in.

## Entrypoint

`apps/server/src/index.ts` is the whole HTTP surface:

```ts
const app = new Hono<EvlogVariables>();
app.use(evlog());                                              // wide-event request logging
app.use("*", async (c, next) => { …identifyUser… await next() });
app.on(["POST", "GET"], "/api/auth/*", (c) => auth.handler(c.req.raw));
app.use("/trpc/*", trpcServer({ router: appRouter, createContext: … }));
app.get("/api/logs/:pod", …SSE log streaming…);
app.get("/healthz", …);    // process-up only
app.get("/readyz", …);     // races Prisma + K8s apiserver with 2s timeout
```

Three routes outside tRPC: the Better-Auth handler at `/api/auth/*`, the SSE pod-logs endpoint at `/api/logs/:pod`, and the two health probes.

## tRPC procedure builders

`packages/api/src/index.ts` defines the four procedure shapes that every router uses:

| Procedure | Gate | Used for |
|---|---|---|
| `publicProcedure` | none (still inside the logging middleware) | the trivial `healthCheck` query |
| `protectedProcedure` | session must exist | reads that don't need an environment context (`audit.list`, `appTemplate.list`) |
| `tenantProcedure` | session + active org + member of that org + provisioned env | every tenant-scoped mutation and read |
| `adminProcedure` | session + platform-admin role | the `admin.*` routers |

`tenantProcedure` re-resolves the tenant on **every** call — see [multi-tenancy](/architecture/multi-tenancy/) — so a member who was just removed from the org can't keep making writes on a stale session.

A per-user mutation token bucket sits on `protectedProcedure`: 60 mutations per minute per user, in-memory. The comment is explicit that this is a single-replica solution; multi-replica deployments should swap it for Redis-backed INCR+EXPIRE or set `replicaCount: 1` in the chart.

## Routers

```
packages/api/src/routers/
├── index.ts                        composes appRouter + exports RouterInputs / RouterOutputs
├── environments.ts                 tenant: env.create / .delete, member mgmt
├── app-templates.ts                admin: template create/update/delete; protected: list/get
├── app-instances.ts                tenant: instance create/delete/restart/credentials
├── workspaces.ts                   tenant: workspace create/update/delete/restart
├── audit.ts                        protected: paginated audit log list
└── admin/
    ├── index.ts                    composes adminRouter
    ├── _shared.ts                  namespaceForEnv, listAcrossEnvs, NamespacedCR
    ├── users.ts                    list, getById, setRole (with last-admin guard), setBan, delete
    ├── environments.ts             listAll, getByName, delete (atomic CR + DB), setQuota
    ├── overview.ts                 the /admin dashboard stats
    ├── instances.ts                cross-env AppInstance admin views
    └── workspaces.ts               cross-env Workspace admin views
```

Each tRPC mutation that touches K8s wraps the call in `try { … } catch (err) { throw k8sErrorToTRPC(err, { fallback, notFoundMessage, alreadyExistsMessage }) }`. That helper lives in `lib/k8s-errors.ts` and maps K8s API errors (404 → `NOT_FOUND`, 409 → `CONFLICT`, 403 → `FORBIDDEN`, 422 → `BAD_REQUEST`, else `INTERNAL_SERVER_ERROR`). The original error stays on `cause` so the logging middleware sees it server-side, but tRPC's default formatter strips `cause` from client responses — no K8s internals leak past the boundary.

## Input validation

`lib/k8s-names.ts` exports `k8sName()` and `cuid()` — Zod factories that enforce RFC 1123 DNS labels (1-63 chars, lowercase, no leading/trailing hyphen) and Prisma CUIDs respectively. Every K8s name input across the routers uses these instead of bare `z.string()`. The `app-templates.create` mutation goes further: a discriminated union over the four source types, with port ranges, byte caps, and a regex that rejects YAML blocks that look like raw K8s manifests at the root (`apiVersion:` / `kind:` — the classic "values-file injection" vector).

## K8s client (`apps/server/src/k8s.ts`)

In-cluster config (`KubeConfig.loadFromDefault()`), one client per resource type:

```ts
export const k8sCoreV1 = kc.makeApiClient(k8s.CoreV1Api);
export const k8sAppsV1 = kc.makeApiClient(k8s.AppsV1Api);
export const k8sCustomObjects = kc.makeApiClient(k8s.CustomObjectsApi);
export const k8sLog = new k8s.Log(kc);
```

A `RequestOptionsAuthenticator`-style interceptor enforces a per-request HTTP timeout so a wedged apiserver can't pin request handlers indefinitely. The interceptor is registered once at module load (see the `addInterceptor` call near the top of the file).

## Postgres / Prisma

`@devhub/db` exports a `createPrismaClient()` factory. The server uses one shared instance for its lifetime (long-running Node process; Prisma manages its own connection pool). Schema is split across `auth.prisma` (generated by Better-Auth's CLI from the auth config — patches that survive regen go in `scripts/regen-auth-schema.sh`), `platform.prisma` (Environment, AuditLog), and `todo.prisma` (legacy from the Better-T-Stack starter, not used in production paths).

Multi-write flows wrap in `prisma.$transaction`:

```ts
await prisma.$transaction([
  prisma.organization.create({ ... }),
  prisma.member.create({ ... }),
  prisma.environment.create({ ... }),
]);
```

So a mid-sequence failure can't leave orphan rows that block re-creates. The audit-log insert deliberately stays outside the transaction — it's best-effort and we don't want a flaky audit insert to undo the surrounding mutation.

## SSE log streaming

`/api/logs/:pod` opens a `k8sLog.log()` stream and pipes it to `streamSSE`. It runs through `resolveTenant()` (the same membership / org / env check `tenantProcedure` does) and verifies the pod is actually managed by devhub (`app.kubernetes.io/managed-by` ∈ {`devhub`, `WorkspaceController`}) before opening the stream. Errors are caught, **logged server-side**, and the client only sees a generic `[devhub] log stream ended unexpectedly` event — K8s apiserver error text never leaves the cluster.
