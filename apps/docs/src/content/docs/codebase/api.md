---
title: API (apps/server + packages/api)
description: Hono entrypoint, tRPC routers, auth context, K8s error normalization.
sidebar:
  order: 3
---

The API is split across two locations.

- apps/server — the runtime. Hono app, Kubernetes client init, server bootstrap.
- packages/api — the type-safe surface the web app consumes. tRPC routers and shared helpers.

The split lets the type contract be imported by the web app without dragging Hono in.

## Entrypoint

apps/server/src/index.ts is the whole HTTP surface:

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

Three routes outside tRPC:

- `/api/auth/*` — Better-Auth handler.
- `/api/logs/:pod` — SSE pod-log streaming.
- `/healthz`, `/readyz` — probes.

## tRPC procedure builders

packages/api/src/index.ts defines four procedure shapes that every router uses:

| Procedure | Gate | Used for |
|---|---|---|
| `publicProcedure` | none (still inside the logging middleware) | the trivial `healthCheck` query |
| `protectedProcedure` | session must exist | reads that don't need an environment context (`audit.list`, `appTemplate.list`) |
| `tenantProcedure` | session + active org + member of that org + provisioned env | every tenant-scoped mutation and read |
| `adminProcedure` | session + platform-admin role | the `admin.*` routers |

`tenantProcedure` re-resolves the tenant on *every* call — see [multi-tenancy](/architecture/multi-tenancy/). A member who was just removed from the org can't keep making writes on a stale session.

A per-user mutation token bucket sits on `protectedProcedure`: 60 mutations per minute per user, in-memory.

That last part — in-memory — is the catch. It's a single-replica solution. Multi-replica deployments should swap it for Redis-backed `INCR + EXPIRE` or set `replicaCount: 1` in the chart.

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

Each tRPC mutation that touches Kubernetes wraps the call in:

```ts
try { ... } catch (err) {
  throw k8sErrorToTRPC(err, { fallback, notFoundMessage, alreadyExistsMessage });
}
```

The helper lives in packages/api/src/lib/k8s-errors.ts. It maps Kubernetes API errors to tRPC codes:

- 404 → `NOT_FOUND`
- 409 → `CONFLICT`
- 403 → `FORBIDDEN`
- 422 → `BAD_REQUEST`
- everything else → `INTERNAL_SERVER_ERROR`

The original error stays on `cause` so the logging middleware sees it server-side. tRPC's default formatter strips `cause` from client responses, so apiserver internals don't leak past the boundary.

## Input validation

packages/api/src/lib/k8s-names.ts exports two Zod factories:

- `k8sName()` — enforces RFC 1123 DNS labels: 1–63 chars, lowercase, no leading or trailing hyphen.
- `cuid()` — accepts Better-Auth nanoid identifiers (the name is historical; it predates the migration off Prisma's `cuid()`).

Every Kubernetes name input across the routers uses these instead of bare `z.string()`.

The `app-templates.create` mutation goes further: a discriminated union over the four source types, port ranges, byte caps, and a regex that rejects YAML blocks that look like raw Kubernetes manifests at the root. (Top-level `apiVersion:` or `kind:` is the classic values-file injection vector.)

## Kubernetes client

apps/server/src/k8s.ts uses in-cluster config, one client per resource type:

```ts
export const k8sCoreV1 = kc.makeApiClient(k8s.CoreV1Api);
export const k8sAppsV1 = kc.makeApiClient(k8s.AppsV1Api);
export const k8sCustomObjects = kc.makeApiClient(k8s.CustomObjectsApi);
export const k8sLog = new k8s.Log(kc);
```

A request interceptor registered once at module load enforces a per-request HTTP timeout, so a wedged apiserver can't pin request handlers indefinitely.

## Postgres / Prisma

`@devhub/db` exports a `createPrismaClient()` factory. The server uses one shared instance for its lifetime — Prisma manages its own connection pool against the long-running Node process.

Schema is split across three files:

- auth.prisma — generated by the Better-Auth CLI from the auth config. Patches that survive regen go in scripts/regen-auth-schema.sh.
- platform.prisma — Environment, AuditLog.
- todo.prisma — legacy from the Better-T-Stack starter. Not used in production paths.

Multi-write flows wrap in `prisma.$transaction`:

```ts
await prisma.$transaction([
  prisma.organization.create({ ... }),
  prisma.member.create({ ... }),
  prisma.environment.create({ ... }),
]);
```

A mid-sequence failure can't leave orphan rows that block re-creates.

The audit-log insert deliberately stays *outside* the transaction. It's best-effort, and we don't want a flaky audit insert to undo the surrounding mutation.

## SSE log streaming

`/api/logs/:pod` opens a `k8sLog.log()` stream and pipes it to `streamSSE`.

It runs through `resolveTenant()` — the same membership / org / env check `tenantProcedure` does — and verifies the pod is actually managed by devhub (`app.kubernetes.io/managed-by` is one of `devhub` or `WorkspaceController`) before opening the stream.

Errors are caught and logged server-side. The client sees a generic `[devhub] log stream ended unexpectedly` event. Apiserver error text never leaves the cluster.
