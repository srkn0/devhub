# devhub — Developer Self-Service Platform

## What This Is

devhub is a Kubernetes developer self-service platform. It provisions isolated developer namespaces with scoped RBAC and lets developers deploy pre-configured backing services (Postgres, Redis, NATS, etc.) and vscode-server workspaces — all through a web UI, with no kubeconfig distribution.

This project merges two prior codebases:
- **kdev** (`/home/serkan/kdev`) — Go CLI with working namespace provisioning + 8 backing service templates
- **devhub boilerplate** — Next.js + Hono/tRPC + Better-Auth + Prisma/Postgres + Kubebuilder operator

## Architecture

Two layers, one direction. External dependencies in `[brackets]`:

```
Web (apps/web/) ──► Hono/tRPC API (apps/server/) ──► Kubebuilder Operator (apps/operator/)
                          │                                    │
                          └── Postgres (packages/db/)          ├── Kubernetes resources
                                                               └── HTTPRoute / TCPRoute ─► [admin's Gateway]
```

- **Web** authenticates via Better-Auth session cookies. No kubeconfig distribution.
- **API** (in-cluster ServiceAccount) creates/reads Kubernetes CRs.
- **Operator** watches CRDs and reconciles actual K8s resources, including Gateway API routes that attach to an admin-provided Gateway.

## Monorepo Layout

```
apps/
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

Auto-exposure is HTTP-only and opt-in per AppTemplate via `spec.expose: { httpPort, path? }`. For `builtin` templates without an explicit `expose`, the catalog provides a default: nats/rabbitmq/elasticsearch/minio expose HTTP on their management/console ports. `Workspace` always auto-exposes via HTTPRoute. TCP backing services (postgres/mysql/redis/mongodb) are intentionally **not** exposed externally — they stay ClusterIP-only and are reached from inside the workspace via Service DNS (`psql -h postgres -p 5432`, etc.). `helm` and `manifest` sources include their own routes; the operator does not auto-expose them.

## Routing architecture

The operator creates `HTTPRoute` resources in each dev namespace. They attach cross-namespace to admin-provided Gateway(s) via `parentRefs`. The Helm chart is strictly **BYO**: it never creates `Gateway`, `Certificate`, or TLS `Secret` resources. The admin's Gateway listener config determines TLS — whatever wildcard or per-host cert it terminates is what users get.

Config flow: `Helm values → ConfigMap → operator (--routing-config) → controllers`. Key values: `operator.routing.baseDomain` (required), `operator.routing.hostnameTemplate` (Go template with `{ .Name, .Namespace, .BaseDomain }` — default produces hostnames like `redis-alice.apps.example.com` so a single-level wildcard cert covers all dev namespaces), `operator.routing.http.parentRefs[]`.

The admin's Gateway listener should permit dev namespaces. `from: All` is easiest; for tighter control use a Selector matching `devhub.srkn.me/dev-namespace: "true"` (the operator labels each dev namespace it creates). The dev-namespace NetworkPolicy is **egress-only** (blocks pods from reaching arbitrary cluster-internal services, allows DNS + HTTPS out + same-namespace pod-to-pod) — ingress is unrestricted, so Traefik reaches workspace/app pods directly. No `ReferenceGrant` needed — routes reference Services in the same namespace.

### Why TCP isn't externally routed

`HTTPRoute` works because the gateway can route by hostname (Host header / SNI). For raw TCP services (postgres, mysql, etc.) hostname routing requires either a protocol-aware proxy per service type (Neon-style) or one external IP/port per instance (heavy). Since dev environments run **in the cluster**, the workspace already has direct access to AppInstance Services via cluster DNS. The web UI surfaces connection strings using internal hostnames; developers running a local IDE can `kubectl port-forward` on demand. `code-server`'s built-in port-forwarding feature surfaces preview URLs under the same wildcard cert via the `PROXY_DOMAIN` env var.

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

To enable auto-exposure in dev, create a routing ConfigMap and pass `--routing-config=/etc/devhub/routing.yaml` to the operator (the Helm chart sets this automatically in production).

## Build

```bash
# Operator
cd apps/operator && go build ./...

# Full monorepo
pnpm build

# Render / lint the Helm chart
helm lint packages/charts/devhub
helm template devhub packages/charts/devhub --set operator.routing.baseDomain=apps.example.com ...
```

## Distribution

The full stack ships as a Helm umbrella chart at `packages/charts/devhub/` with three subcharts: `operator`, `server`, `web`. Each can be toggled via `<name>.enabled`. Shared config lives in a Secret named by `global.configSecretName` (default `devhub-config`) — either pre-create it or set `secret.create=true` and supply `secret.values`. Strictly BYO for cluster networking — see the chart README for prerequisites (Gateway, TLS, listener `allowedRoutes`, namespace labels).

## Delivery Slices

Work through these in order — each is independently shippable:

1. **Slice 1** — `DeveloperEnvironment` CRD + reconciler → API `environments` router → web `/environments` page
2. **Slice 2** — `AppTemplate` (builtin) + `AppInstance` CRDs → API routers → web `/templates`, `/dashboard`, `/instances/new`
3. **Slice 3** — `AppTemplate` Helm + manifest source types → template creation UI
4. **Slice 4** — `Workspace` CRD wired into API + web `/workspaces`
5. **Slice 5** — Gateway API auto-exposure (HTTPRoute/TCPRoute) + Helm chart distribution at `packages/charts/devhub/`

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
