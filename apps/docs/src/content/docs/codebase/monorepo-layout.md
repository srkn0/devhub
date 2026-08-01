---
title: Monorepo layout
description: What each app and package owns. pnpm workspaces + Turbo.
sidebar:
  order: 1
---

pnpm workspace (pnpm-workspace.yaml) with two top-level groups: apps/ and packages/. Builds orchestrated by Turborepo (turbo.json).

The Go modules in apps/operator/ are independent. They pull their own deps via go.mod and don't see the npm workspace.

## apps/

| App | Stack | What it does |
|---|---|---|
| operator | Go + controller-runtime / Kubebuilder | Reconciles the four CRDs. Runs as a Deployment in the platform namespace. |
| server | Hono + tRPC | The API. In-cluster Service; talks to Postgres and the Kubernetes apiserver. |
| web | Next.js 16 (App Router) + React 19 | The UI. The only externally-exposed surface; proxies `/api/*` and `/trpc/*` to the server. |
| docs | Astro Starlight | This site. |

## packages/

| Package | Used by | What's inside |
|---|---|---|
| api | server | tRPC routers (`routers/*.ts`, `routers/admin/*.ts`), procedure builders, shared lib helpers for K8s errors, tenancy, audit, name validation. |
| auth | server, web | Better-Auth instance + plugin config, session/role type helpers, nodemailer wrapper. |
| db | server, auth | Prisma schema (split into `auth.prisma`, `platform.prisma`, `todo.prisma`), Prisma client factory, local docker-compose for dev. |
| env | everywhere | Zod-validated env vars (`src/server.ts`, `src/web.ts`). Fails loud at startup if anything's missing. |
| ui | web, docs | shadcn-style primitives (`dh-button`, `dh-card`, etc.) plus design tokens in `src/styles/globals.css`. |
| config | every TS package | Shared `tsconfig.base.json` with `strict: true` and `noUncheckedIndexedAccess`. |
| charts/devhub | distribution | Helm umbrella chart with three subcharts (operator, server, web), bundled Postgres, and operator metrics NetworkPolicy support. |

## Dependency direction

```
                    web ──┬──► api ──┬──► auth ──► db
                          │          │
                          │          └──► env
                          │
                          ▼
                         ui (also imports nothing)

operator runs in its own Go module; it doesn't import any TS package.
The Go code is wholly inside apps/operator/.
```

Web and server share packages/api for the tRPC router type. The client is type-safe end to end via `@trpc/client` + `inferRouterOutputs`.

Auth and db are exposed to both server and web but in different ways. The server uses Better-Auth's API surface (`auth.api.getSession`). The web app uses two paths:

- The React client (`@/lib/auth-client.ts`) for `useSession()` in client components.
- A thin fetch wrapper (`@/lib/session-server.ts`) for server components.

The React client holds a module-scope nanostore that's unsafe in a Node.js server with concurrent users. RSC paths bypass it for that reason.

## Adding a new package

`pnpm add @something/foo --filter @devhub/api` adds to a specific workspace package.

The root package.json deliberately has very few deps. Common ones live in pnpm-workspace.yaml's catalog so versions stay in sync.

## Build flow

```
pnpm install                                  # workspace install
pnpm check-types                              # tsc -b across packages
pnpm build                                    # turbo build (parallelised by dep graph)
cd apps/operator && make build                # Go binary
```

The Turbo pipeline (turbo.json) wires task dependencies: `web#build` depends on `@devhub/ui#build`, etc. A single `pnpm build` does the right thing.

## CI

.github/workflows/docker-build.yaml orchestrates the full release pipeline:

1. **Affected detection via Turbo.** Only apps with changes get built.
2. **Per-app Docker build** with tag rules per ref. PR builds aren't pushed; `main` pushes `:edge` and `:main-<sha>`; semver tags push `:1.4.2`, `:1.4`, `:1`, and `:latest`.
3. **Helm chart**: lint, CRD-sync verification (operator's config/crd/bases/ vs chart's crds/), chart-RBAC-sync verification, render in two scenarios (defaults + ingress on), package as `.tgz` artifact.
4. **OCI publish on tag push**: chart pushed to `oci://ghcr.io/<owner>/charts/devhub:<version>`, subchart versions patched in lockstep.

Tests aren't gated in CI yet — that's tracked separately. For the operator: `cd apps/operator && make test` runs unit and envtest locally.
