# server

Hono entry point for the devhub API. Mounts the tRPC router from [`packages/api`](../../packages/api/), wires the Kubernetes client and auth context, and exposes the SSE log-streaming route. Routes:

| Path | Handler |
|---|---|
| `/trpc/*` | tRPC router from `@devhub/api` |
| `/auth/*` | Better-Auth handlers (sessions, OAuth, password reset) |
| `/api/logs/...` | SSE pod-log stream — see [`src/index.ts`](./src/index.ts) |
| `/healthz` | liveness probe |

Real router code lives in [`packages/api/src/routers/`](../../packages/api/src/routers/). This package is the runtime shell: env validation, K8s client setup, Hono middleware, request logging.

## Development

`pnpm dev` runs [`tsx watch`](https://github.com/privatenumber/tsx) on `src/index.ts`. Hot-reloads on source change. Listens on port 3000.

`pnpm build` bundles via [tsdown](https://github.com/sxzz/tsdown) into `dist/index.mjs`.

## In-cluster

The chart's [`server` subchart](../../packages/charts/devhub/charts/server/) deploys this as a Deployment. Inside the pod the K8s client uses the in-cluster config (`rest.InClusterConfig()` equivalent — `@kubernetes/client-node`'s `loadFromCluster()`). RBAC: the chart's `devhub-server` ClusterRole grants read on all devhub.srkn.me resources plus the pod log subresource. See [`packages/charts/devhub/charts/server/templates/rbac.yaml`](../../packages/charts/devhub/charts/server/templates/rbac.yaml).
