---
title: Monorepo layout
description: What each app and package owns. pnpm workspaces + Turbo.
sidebar:
  order: 1
---

pnpm workspace (`pnpm-workspace.yaml`) with two top-level groups: `apps/*` and `packages/*`. Build orchestrated by Turborepo (`turbo.json`). Go modules in `apps/operator` are independent — they pull their own deps via `go.mod` and don't see the npm workspace.

## apps/

| App | Stack | What it does |
|---|---|---|
| `operator` | Go + controller-runtime / Kubebuilder | Reconciles the four CRDs. Runs as a Deployment in the platform namespace. |
| `server` | Hono + tRPC | The API. In-cluster Service; talks to Postgres + the K8s apiserver. |
| `web` | Next.js 16 (App Router) + React 19 | The UI. The only externally-exposed surface; proxies `/api/*` and `/trpc/*` to the server. |
| `docs` | Astro Starlight | This site. |

## packages/

| Package | Used by | What's inside |
|---|---|---|
| `api` | `server` | tRPC routers (`routers/*.ts`, `routers/admin/*.ts`), procedure builders (`index.ts`), shared lib (`lib/k8s-errors.ts`, `lib/tenancy.ts`, `lib/audit.ts`, `lib/k8s-names.ts`). |
| `auth` | `server`, `web` | Better-Auth instance + plugin config (`index.ts`), session/role helpers (`types.ts`), nodemailer wrapper (`mailer.ts`). |
| `db` | `server`, `auth` | Prisma schema (`prisma/schema/*.prisma`), Prisma client factory (`src/index.ts`), local docker-compose for dev. |
| `env` | everywhere | Zod-validated env vars (`src/server.ts`, `src/web.ts`) — fails loud at startup if anything's missing. |
| `ui` | `web`, `docs` | shadcn-style primitives (`dh-button`, `dh-card`, etc.) plus design tokens in `src/styles/globals.css`. |
| `config` | every TS package | Shared `tsconfig.base.json` with `strict: true` + `noUncheckedIndexedAccess`. |
| `charts/devhub` | distribution | Helm umbrella chart with three subcharts (`operator`, `server`, `web`) + bundled postgres + NetworkPolicy templates. |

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

Web and server share `packages/api` for the tRPC router type (the client is type-safe end-to-end via `@trpc/client` + `inferRouterOutputs`). Auth and DB are exposed to both `server` and `web` but in different ways: the server uses Better-Auth's API surface (`auth.api.getSession`), while web uses the React client (`@/lib/auth-client.ts`) for `useSession()` in client components and a thin fetch wrapper (`@/lib/session-server.ts`) for server components — the React client holds a module-scope nanostore that's unsafe in a Node.js server with concurrent users, so RSC paths bypass it.

## Adding a new package

`pnpm add @something/foo --filter @devhub/api` adds to a specific workspace package. The root `package.json` deliberately has very few deps — common ones live in `pnpm-workspace.yaml`'s catalog so versions stay in sync.

## Build flow

```
pnpm install                                  # workspace install
pnpm check-types                              # tsc -b across packages
pnpm build                                    # turbo build (parallelised by dep graph)
cd apps/operator && make build                # Go binary
```

Turbo pipeline (`turbo.json`) wires task dependencies: `web#build` depends on `@devhub/ui#build`, etc., so a single `pnpm build` does the right thing.

## CI

`.github/workflows/docker-build.yaml` orchestrates the full release pipeline:

1. **Affected detection** via Turbo — only apps with changes get built.
2. **Per-app Docker build** with tag rules per ref (PR builds aren't pushed; `main` pushes `:edge` + `:main-<sha>`; semver tags push `:1.4.2` + `:1.4` + `:1` + `:latest`).
3. **Helm chart**: lint, CRD-sync verification (operator's `config/crd/bases/` vs chart's `crds/`), render in two scenarios (defaults + ingress on), package as `.tgz` artifact.
4. **OCI publish on tag push**: chart is pushed to `oci://ghcr.io/<owner>/charts/devhub:<version>`, subchart versions patched in lockstep.

Tests aren't gated in CI yet — that's tracked separately. For the operator, `cd apps/operator && make test` runs unit + envtest locally.
