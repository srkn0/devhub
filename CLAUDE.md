# devhub — Developer Self-Service Platform

## What This Is

devhub is a Kubernetes developer self-service platform. It provisions isolated developer namespaces with scoped RBAC and lets developers deploy pre-configured backing services (Postgres, Redis, NATS, etc.) and vscode-server workspaces — all through a web UI or CLI, with no kubeconfig distribution.

This project merges two prior codebases:
- **kdev** (`/home/serkan/kdev`) — Go CLI with working namespace provisioning + 8 backing service templates
- **devhub boilerplate** — Next.js + Hono/tRPC + Better-Auth + Prisma/Postgres + Kubebuilder operator

## Architecture

Three layers, one direction:

```
CLI (apps/cli/)     ─┐
                     ├──► Hono/tRPC API (apps/server/) ──► Kubebuilder Operator (apps/operator/)
Web (apps/web/)     ─┘         │                                    │
                               └── Postgres (packages/db/)          └── Kubernetes resources
```

- **CLI and web** authenticate via Better-Auth API tokens. No kubeconfig distribution.
- **API** (in-cluster ServiceAccount) creates/reads Kubernetes CRs.
- **Operator** watches CRDs and reconciles actual K8s resources.

## Monorepo Layout

```
apps/
  cli/        ← Go CLI (Cobra), ported from kdev
  operator/   ← Kubebuilder operator (Go), extended from devhub
  server/     ← Hono + tRPC API (TypeScript)
  web/        ← Next.js frontend (TypeScript)
  docs/       ← Astro Starlight docs
packages/
  api/        ← tRPC routers (shared between server and web)
  auth/       ← Better-Auth config
  db/         ← Prisma schema + client
  env/        ← Zod env validation
  ui/         ← shadcn/ui components
```

## CRDs (group: devhub.srkn.me/v1alpha1)

| CRD | Scope | Purpose |
|-----|-------|---------|
| `DeveloperEnvironment` | Namespaced (operator ns) | Provisions dev namespace + SA + RBAC + NetworkPolicy |
| `AppTemplate` | Cluster-scoped | Blueprint for a deployable service (builtin/fields/helm/manifest) |
| `AppInstance` | Namespaced (dev ns) | Deployed copy of an AppTemplate |
| `Workspace` | Namespaced (dev ns) | vscode-server with git repos + SSH key (existing) |

AppTemplate source types (exactly one required):
- `builtin` — one of kdev's 8 presets (postgres, redis, mongodb, mysql, nats, rabbitmq, elasticsearch, minio)
- `fields` — custom: image, ports, env, storage, resources
- `helm` — Helm chart reference (repo, chart, version, values)
- `manifest` — raw inline K8s YAML

## CLI Commands

```
devhub auth login / logout

devhub env list / create <name> --email <email> / delete <name>   # admin

devhub app list / deploy <template> --name <n> / destroy <name>   # user
devhub app credentials <name> / forward <name>

devhub workspace list / create --repo <url> / delete <name>       # user
```

## Web UI Routes

| Route | Role | Purpose |
|-------|------|---------|
| `/dashboard` | user | AppInstances + Workspaces overview |
| `/environments` | admin | Manage DeveloperEnvironments |
| `/templates` | admin | Manage AppTemplates |
| `/instances/new` | user | Deploy AppInstance from template |
| `/workspaces` | user | Manage Workspaces |

## Dev Environment

DevSpace is configured for live development against the cluster:

```bash
devspace dev
```

## Build

```bash
# CLI
cd apps/cli && go build -o devhub .

# Operator
cd apps/operator && go build ./...

# Full monorepo
pnpm build
```

## Delivery Slices

Work through these in order — each is independently shippable:

1. **Slice 1** — `DeveloperEnvironment` CRD + reconciler → API `environments` router → web `/environments` page → `devhub env` CLI commands + `devhub auth login/logout`
2. **Slice 2** — `AppTemplate` (builtin) + `AppInstance` CRDs → API routers → web `/templates`, `/dashboard`, `/instances/new` → `devhub app` CLI commands
3. **Slice 3** — `AppTemplate` Helm + manifest source types → template creation UI
4. **Slice 4** — `Workspace` CRD wired into API + web `/workspaces` → `devhub workspace` CLI commands

## Key Reference

- Full design spec: `docs/superpowers/specs/2026-05-11-devhub-platform-design.md`
- Prior kdev codebase (reference for porting): `/home/serkan/kdev`
  - Backing service templates: `/home/serkan/kdev/templates/`
  - Namespace provisioning: `/home/serkan/kdev/internal/provision.go`
  - Port-forwarding: `/home/serkan/kdev/internal/forward.go`
- Better-Auth config: `packages/auth/src/index.ts`
- Existing Workspace CRD: `apps/operator/api/v1alpha1/workspace_types.go`
- Existing Workspace controller: `apps/operator/internal/controller/workspace_controller.go`

## Known Issues in kdev (resolve when porting)

- Parameter order inconsistency across service templates — check each signature before porting
- `minio.go` uses `:latest` — pin to a specific version
- `context.TODO()` throughout — thread proper context from Cobra commands
