# devhub Platform Design Spec

*Date: 2026-05-11*

## Context

`kdev` is a working Go CLI that provisions isolated Kubernetes developer namespaces (scoped RBAC, NetworkPolicy) and deploys backing services (Postgres, Redis, etc.) via a template system. It requires distributing kubeconfigs to developers, which is operationally messy and excludes non-CLI users.

`devhub` is a production-ready monorepo (Next.js + Hono/tRPC + Better-Auth + Prisma/Postgres + Kubebuilder operator) with a `Workspace` CRD that deploys vscode-server instances.

**Goal:** Merge both projects into the `devhub` monorepo, creating a full developer self-service platform. The operator owns all Kubernetes resource lifecycle. The API is the single control plane for both CLI and web. No kubeconfig distribution — CLI authenticates via Better-Auth API tokens.

**Base directory:** `/home/serkan/devhub/new/devhub`
**Dev environment:** DevSpace already configured against a live cluster.

---

## Architecture

### Repository Layout

```
devhub/
├── apps/
│   ├── cli/          ← NEW: Go CLI (port of kdev, Cobra-based)
│   ├── operator/     ← EXTEND: add 3 new CRDs + reconcilers
│   ├── server/       ← EXTEND: add tRPC routers + K8s client
│   ├── web/          ← EXTEND: add pages/components for new resources
│   └── docs/         (unchanged)
├── packages/
│   ├── api/          ← EXTEND: new tRPC routers
│   ├── auth/         (unchanged)
│   ├── db/           ← EXTEND: new Prisma models (AuditLog, UserEnvironment)
│   ├── ui/           ← EXTEND: new shadcn components
│   └── ...           (unchanged)
```

### Data Flow

```
CLI (Go, Cobra)  ──┐
                   ├──► Hono/tRPC API (Better-Auth session) ──► K8s CRDs (via in-cluster SA)
Web (Next.js)    ──┘             │
                                 └── Postgres (user/session/audit data)
                                             ↑
                             Kubebuilder Operator watches CRDs
                             and reconciles K8s resources
```

- CLI authenticates with Better-Auth API tokens stored in `~/.devhub/config.json`
- API pod uses in-cluster ServiceAccount + RBAC to create/read/patch CRDs
- Operator watches CRDs and owns the actual Kubernetes resource lifecycle
- No kubeconfig distribution at any point

---

## CRDs (apps/operator/ — group: devhub.srkn.me/v1alpha1)

### 1. DeveloperEnvironment (Namespaced — operator namespace)

Provisions a developer's isolated namespace with scoped RBAC.

```yaml
kind: DeveloperEnvironment
metadata:
  name: alice
  namespace: devhub-system
spec:
  displayName: "Alice"
  email: alice@example.com
status:
  namespace: devhub-alice
  conditions: [...]
```

**Reconciler creates:**
- Namespace `devhub-<name>`
- ServiceAccount `<name>` in that namespace
- Secret (ServiceAccountToken) bound to the SA
- Role with scoped permissions (devhub CRDs only in namespace, not cluster-wide)
- RoleBinding binding SA → Role
- NetworkPolicy: allow same-ns + kube-system DNS + external HTTPS; block everything else

**GitOps:** Ops admin drops `DeveloperEnvironment` CRs into git; operator handles the rest.

---

### 2. AppTemplate (Cluster-scoped)

Blueprint for a deployable service. Managed by ops. Devs reference it via `AppInstance`.

```yaml
kind: AppTemplate
metadata:
  name: postgres-16
spec:
  displayName: "PostgreSQL 16"
  description: "Relational database"
  needsPassword: true
  source:
    # Exactly one of the following:
    builtin:
      preset: postgres          # one of: postgres, redis, mongodb, mysql,
                                #         nats, rabbitmq, elasticsearch, minio
    fields:
      image: my-service:1.0
      ports:
        - name: http
          port: 8080
      env:
        - name: MODE
          value: production
      storage: "5Gi"
      resources:
        cpu: "500m"
        memory: "512Mi"
    helm:
      repo: https://charts.bitnami.com/bitnami
      chart: kafka
      version: "26.0.0"
      values:
        replicaCount: 1
    manifest:
      inline: |
        apiVersion: apps/v1
        kind: Deployment
        ...
```

Built-in presets ported from `/home/serkan/kdev/templates/`:
`postgres`, `redis`, `mongodb`, `mysql`, `nats`, `rabbitmq`, `elasticsearch`, `minio`

---

### 3. AppInstance (Namespaced — dev namespace)

A deployed copy of an AppTemplate in a developer's namespace.

```yaml
kind: AppInstance
metadata:
  name: my-db
  namespace: devhub-alice
spec:
  templateRef: postgres-16
  storage: "2Gi"       # optional override where template allows
status:
  ready: true
  credentialsSecret: my-db-credentials
  conditions: [...]
```

**Reconciler creates:**
- Deployment + Service (always)
- PVC (if storage defined in template or override)
- Secret `<name>-credentials` (if `needsPassword: true`, password auto-generated)

---

### 4. Workspace (Namespaced — existing, unchanged)

Existing CRD from devhub boilerplate. Deploys vscode-server with git repos + SSH key support. No changes to CRD or reconciler in this project. Wired into API + web in Slice 4.

---

## API Layer (packages/api/ + apps/server/)

All procedures protected by Better-Auth session middleware. Roles: `admin` (ops) or `user` (dev).

| Router | Procedure | Role | Description |
|--------|-----------|------|-------------|
| `environments` | `list` | admin | List all DeveloperEnvironments |
| | `create(name, email)` | admin | Create DeveloperEnvironment CR |
| | `delete(name)` | admin | Delete DeveloperEnvironment CR |
| | `getStatus(name)` | admin | Get CR status + conditions |
| `appTemplates` | `list` | all | List available AppTemplates |
| | `create(spec)` | admin | Create AppTemplate CR |
| | `update(name, spec)` | admin | Patch AppTemplate CR |
| | `delete(name)` | admin | Delete AppTemplate CR |
| `appInstances` | `list` | user | List AppInstances in own namespace |
| | `create(templateRef, name)` | user | Create AppInstance CR |
| | `delete(name)` | user | Delete AppInstance CR |
| | `getCredentials(name)` | user | Read credentials Secret |
| `workspaces` | `list` | user | List Workspaces |
| | `create(spec)` | user | Create Workspace CR |
| | `delete(name)` | user | Delete Workspace CR |

**API pod RBAC:** ClusterRole with create/get/list/watch/update/delete on all devhub CRDs, plus get/list on Secrets in dev namespaces (for credential forwarding).

---

## Web UI (apps/web/)

New pages added to existing Next.js app:

| Route | Role | Purpose |
|-------|------|---------|
| `/dashboard` | user | AppInstances + Workspaces overview |
| `/environments` | admin | List + create + delete DeveloperEnvironments |
| `/templates` | admin | List + create + edit + delete AppTemplates |
| `/instances/new` | user | Pick template → deploy AppInstance |
| `/workspaces` | user | List + create Workspaces |

New shadcn/ui components: `TemplateCard`, `InstanceTable`, `EnvironmentTable`, `CredentialsModal`.

---

## CLI (apps/cli/)

New Go module in the monorepo. Cobra-based, statically compiled. Auth state in `~/.devhub/config.json`.

```
devhub auth login                          # email/password → store API token
devhub auth logout

devhub env list                            # admin
devhub env create <name> --email <email>   # admin
devhub env delete <name>                   # admin

devhub app list                            # user
devhub app deploy <template> --name <n>    # user
devhub app destroy <name>                  # user
devhub app credentials <name>             # user: print connection details
devhub app forward <name>                  # user: SPDY port-forward

devhub workspace list                      # user
devhub workspace create --repo <url>       # user
devhub workspace delete <name>             # user
```

Port-forward: API returns pod name + port info; CLI does SPDY port-forward directly (ported from `/home/serkan/kdev/internal/forward.go`). Bubbletea TUI dropped — simple table output only.

---

## Postgres Schema Additions (packages/db/)

K8s is the source of truth for resources. Minimal Postgres additions:

```prisma
model AuditLog {
  id        String   @id @default(cuid())
  userId    String
  action    String   // e.g. "env.create", "app.deploy"
  resource  String   // CR name
  createdAt DateTime @default(now())
  user      User     @relation(fields: [userId], references: [id])
}

model UserEnvironment {
  userId    String @unique
  namespace String // e.g. "devhub-alice"
  user      User   @relation(fields: [userId], references: [id])
}
```

---

## Delivery Slices

### Slice 1 — Developer Environments
- Operator: `DeveloperEnvironment` CRD + reconciler
- API: `environments` router (list, create, delete, getStatus)
- Web: `/environments` page (admin)
- CLI: `devhub auth login/logout` + `devhub env` commands

### Slice 2 — App Templates + Instances (builtin presets)
- Operator: `AppTemplate` CRD (builtin source type) + `AppInstance` CRD + reconcilers
- Port kdev's 8 templates: postgres, redis, mongodb, mysql, nats, rabbitmq, elasticsearch, minio
- API: `appTemplates` + `appInstances` routers
- Web: `/templates`, `/dashboard`, `/instances/new` pages
- CLI: `devhub app` commands

### Slice 3 — Custom AppTemplates (Helm + manifest)
- Operator: `helm` and `manifest` source types in AppTemplate reconciler
- Web: template creation form with source type selector

### Slice 4 — Workspace integration
- API: `workspaces` router (Workspace CRD already exists in operator)
- Web: `/workspaces` page
- CLI: `devhub workspace` commands

---

## Verification Plan

- **Operator:** `go test ./...` in `apps/operator/`; manually apply CRs with `kubectl apply` and verify K8s resources are created/deleted
- **API:** tRPC procedure tests; verify auth middleware rejects unauthenticated requests
- **Web:** `pnpm dev` — log in as admin (create environment, manage templates) and as user (deploy AppInstance, view credentials)
- **CLI:** `devhub auth login` → `devhub env list` → `devhub app deploy postgres --name test-db` → `devhub app credentials test-db` → `devhub app forward test-db`
- **DevSpace:** `devspace dev` — verify hot reload for operator + server + web against live cluster
- **End-to-end Slice 1:** Ops creates `DeveloperEnvironment` → namespace appears in cluster → dev logs in → dashboard shows their namespace

---

## Key Files to Create

| Path | Description |
|------|-------------|
| `apps/cli/` | New Go module: go.mod, main.go, cmd/, internal/ |
| `apps/operator/api/v1alpha1/developerenvironment_types.go` | DeveloperEnvironment CRD types |
| `apps/operator/api/v1alpha1/apptemplate_types.go` | AppTemplate CRD types |
| `apps/operator/api/v1alpha1/appinstance_types.go` | AppInstance CRD types |
| `apps/operator/internal/controller/developerenvironment_controller.go` | DeveloperEnvironment reconciler |
| `apps/operator/internal/controller/apptemplate_controller.go` | AppTemplate reconciler |
| `apps/operator/internal/controller/appinstance_controller.go` | AppInstance reconciler |
| `packages/api/src/routers/environments.ts` | environments tRPC router |
| `packages/api/src/routers/app-templates.ts` | appTemplates tRPC router |
| `packages/api/src/routers/app-instances.ts` | appInstances tRPC router |
| `packages/api/src/routers/workspaces.ts` | workspaces tRPC router |
| `packages/db/prisma/schema/platform.prisma` | AuditLog + UserEnvironment models |
| `apps/web/app/environments/page.tsx` | Environments admin page |
| `apps/web/app/templates/page.tsx` | Templates admin page |
| `apps/web/app/workspaces/page.tsx` | Workspaces user page |

## Key Files to Modify

| Path | Change |
|------|--------|
| `apps/operator/api/v1alpha1/groupversion_info.go` | Register new CRD types |
| `apps/operator/cmd/main.go` | Register new controllers |
| `packages/api/src/routers/index.ts` | Mount new routers |
| `apps/server/src/index.ts` | Add K8s client setup for in-cluster SA |
| `apps/web/app/dashboard/page.tsx` | Add AppInstances + Workspaces overview |
