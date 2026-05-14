# devhub Platform Design Spec

*Date: 2026-05-11 — updated after Slice 1 delivery*

## Context

`kdev` is a working Go CLI that provisions isolated Kubernetes developer namespaces (scoped NetworkPolicy) and deploys backing services (Postgres, Redis, etc.) via a template system. It requires distributing kubeconfigs to developers, which is operationally messy and excludes non-CLI users.

`devhub` is a production-ready monorepo (Next.js + Hono/tRPC + Better-Auth + Prisma/Postgres + Kubebuilder operator) with a `Workspace` CRD that deploys vscode-server instances.

**Goal:** Merge both projects into the `devhub` monorepo, creating a full developer self-service platform. The operator owns all Kubernetes resource lifecycle. The API is the single control plane for both CLI and web. No kubeconfig distribution — CLI authenticates via Better-Auth API tokens.

**Base directory:** `/home/serkan/devhub/new/devhub`
**Dev environment:** DevSpace already configured against a live cluster.

---

## Multi-Tenancy Model

Each **DeveloperEnvironment** maps 1:1 to a **Better-Auth Organization**. This provides:
- Member management (owner / admin / member roles) per environment
- Active organization switching — the session tracks `activeOrganizationId`, which scopes what AppInstances, Workspaces etc. the user sees
- Any authenticated user can create an environment; no platform-wide admin role needed

**Key relationships:**
- `DeveloperEnvironment` (K8s CR) ↔ `Organization` (Better-Auth) ↔ `Environment` (Prisma, links the two)
- `Member` (Better-Auth) — userId + organizationId + role
- Creator of an environment is automatically the `owner` of the corresponding org

**Roles within an environment:**
| Role | Can do |
|------|--------|
| `owner` | Full control: manage members, delete environment |
| `admin` | Manage members (add/remove), deploy apps |
| `member` | View and use resources in the environment |

**Active organization:** Stored as `activeOrganizationId` on the session (Better-Auth organization plugin). Used to scope AppInstances, Workspaces, and other user-facing resources to the currently selected environment.

---

## Architecture

### Repository Layout

```
devhub/
├── apps/
│   ├── cli/          ← Go CLI (Cobra-based, ported from kdev)
│   ├── operator/     ← Kubebuilder operator — CRDs + reconcilers
│   ├── server/       ← Hono + tRPC API
│   ├── web/          ← Next.js frontend
│   └── docs/         (unchanged)
├── packages/
│   ├── api/          ← tRPC routers (shared between server and web types)
│   ├── auth/         ← Better-Auth config (admin + apiKey + organization plugins)
│   ├── db/           ← Prisma schema + client
│   ├── ui/           ← shadcn/ui components
│   └── ...
```

### Data Flow

```
CLI (Go, Cobra)  ──┐
                   ├──► Hono/tRPC API (Better-Auth session) ──► K8s CRDs (via in-cluster SA)
Web (Next.js)    ──┘             │
                                 └── Postgres (user/session/org/member/audit data)
                                             ↑
                             Kubebuilder Operator watches CRDs
                             and reconciles K8s resources
```

- CLI authenticates with Better-Auth API tokens stored in `~/.devhub/config.json`
- API pod uses in-cluster ServiceAccount + RBAC to create/read/patch CRDs
- Operator watches CRDs and owns the actual Kubernetes resource lifecycle
- No kubeconfig distribution at any point

### Better-Auth Plugins

| Plugin | Purpose |
|--------|---------|
| `admin()` | Platform admin role on `User.role` (for future ops tooling) |
| `apiKey()` | Bearer token auth for CLI (`Authorization: Bearer <key>`) |
| `organization()` | Per-environment membership, roles, active org session tracking |

Schema changes generated via `better-auth generate` CLI — never hand-edited.

---

## CRDs (apps/operator/ — group: devhub.srkn.me/v1alpha1)

### 1. DeveloperEnvironment (Cluster-scoped)

> **Design note:** Cluster-scoped (not Namespaced in the operator namespace) because the reconciler creates a `Namespace` resource. K8s forbids namespace-scoped owners from owning cluster-scoped resources. Being cluster-scoped allows `ctrl.SetControllerReference` on the created Namespace, enabling cascading deletion.

Provisions an isolated namespace for an environment.

```yaml
kind: DeveloperEnvironment
metadata:
  name: alice-dev          # environment name = K8s name = org slug
spec:
  ownerEmail: alice@example.com
status:
  namespaceName: devhub-alice-dev
  phase: Ready             # Provisioning | Ready | Terminating | Failed
  conditions: [...]
```

**Reconciler creates:**
- Namespace `devhub-<name>` with labels `devhub.srkn.me/environment` and `devhub.srkn.me/owner-email`
- Owned via controller reference (cascade-deletes on CR deletion)
- NetworkPolicy `devhub-env-policy` inside the namespace:
  - Ingress: allow same-namespace pods
  - Egress: allow kube-system DNS (port 53), external HTTPS (port 443), same-namespace pods

**Not created by reconciler (dropped from original spec):**
- No ServiceAccount, Role, or RoleBinding — devs interact exclusively via the API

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

A deployed copy of an AppTemplate scoped to a developer's environment namespace.

```yaml
kind: AppInstance
metadata:
  name: my-db
  namespace: devhub-alice-dev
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

Existing CRD from devhub boilerplate. Deploys vscode-server with git repos + SSH key support. No changes to CRD or reconciler. Wired into API + web in Slice 4.

---

## API Layer (packages/api/ + apps/server/)

All procedures require an authenticated session (`protectedProcedure`). Authorization is enforced by membership role within each environment, not by a platform-wide admin flag.

### environments router

| Procedure | Auth | Description |
|-----------|------|-------------|
| `list` | any user | Returns environments where the caller is a member. Includes `myRole`, `orgId`, `memberCount`, `phase`, `namespaceName`. |
| `create(name)` | any user | Creates DeveloperEnvironment CR + Better-Auth Organization. Caller becomes owner. |
| `delete(name)` | owner | Deletes CR + org + all members. |
| `getStatus(name)` | member | Live CR phase + conditions from K8s. |
| `listMembers(name)` | member | List all members with userId, email, name, role. |
| `addMember(name, email, role?)` | owner/admin | Add a registered user by email. Default role: `member`. |
| `removeMember(name, memberId)` | owner/admin | Remove a member (cannot remove owner). |
| `leaveEnvironment(name)` | member | Caller leaves the environment (owners must delete instead). |

### appTemplates router *(Slice 2)*

| Procedure | Auth | Description |
|-----------|------|-------------|
| `list` | any user | List available AppTemplates |
| `create(spec)` | platform admin | Create AppTemplate CR |
| `update(name, spec)` | platform admin | Patch AppTemplate CR |
| `delete(name)` | platform admin | Delete AppTemplate CR |

### appInstances router *(Slice 2)*

Scoped to the caller's **active organization** (environment). The namespace used is `activeOrg.environment.namespaceName`.

| Procedure | Auth | Description |
|-----------|------|-------------|
| `list` | member | List AppInstances in active environment's namespace |
| `create(templateRef, name)` | owner/admin | Create AppInstance CR |
| `delete(name)` | owner/admin | Delete AppInstance CR |
| `getCredentials(name)` | member | Read credentials Secret from namespace |

### workspaces router *(Slice 4)*

| Procedure | Auth | Description |
|-----------|------|-------------|
| `list` | member | List Workspaces in active environment's namespace |
| `create(spec)` | owner/admin | Create Workspace CR |
| `delete(name)` | owner/admin | Delete Workspace CR |

**API pod RBAC:** ClusterRole with create/get/list/watch/update/delete on all devhub CRDs, plus get/list on Secrets in dev namespaces (for credential forwarding).

---

## Web UI (apps/web/)

### Header

- **OrgSwitcher** (shown when logged in): dropdown listing all environments the user is a member of. Clicking an entry calls `organization.setActive()` and refreshes the session. Active env is shown with name + "active" label. Used to scope AppInstances, Workspaces, etc.
- **Environments** nav link shown for all authenticated users.

### Pages

| Route | Auth | Purpose |
|-------|------|---------|
| `/environments` | logged in | List all environments user belongs to. Create new environment. Expand row to manage members. Active env highlighted. Delete (owner only). |
| `/dashboard` | logged in | AppInstances + Workspaces for active environment *(Slice 2)* |
| `/templates` | platform admin | List + create + edit + delete AppTemplates *(Slice 2)* |
| `/instances/new` | owner/admin | Pick template → deploy AppInstance in active env *(Slice 2)* |
| `/workspaces` | logged in | List + create Workspaces in active env *(Slice 4)* |

### `/environments` page detail

- **Table columns:** expand toggle, Name (+ "active" badge), Your Role, Namespace, Phase, Members count, Created, Delete button (owner only)
- **Expanded row (MemberPanel):** shows member list with role badges; Add member form (owner/admin); Remove button for non-owners (owner/admin); Leave button for current user if non-owner
- **Create modal:** Name field only (caller becomes owner)
- **Delete modal:** confirmation with warning about namespace + resource deletion

---

## CLI (apps/cli/)

Go module in the monorepo. Cobra-based, statically compiled. Auth state in `~/.devhub/config.json`.

```
devhub auth login [--server <url>]    # email/password → create API key → store
devhub auth logout                    # remove stored credentials

devhub env list                       # list envs user is a member of
devhub env create <name>              # create env (caller becomes owner)
devhub env delete <name>              # delete env (owner only)
devhub env members <name>             # list members
devhub env add-member <name> --email <e> [--role member|admin|owner]
devhub env remove-member <name> --member-id <id>

devhub app list                       # list AppInstances in active env  *(Slice 2)*
devhub app deploy <template> --name <n>   # *(Slice 2)*
devhub app destroy <name>             # *(Slice 2)*
devhub app credentials <name>         # print connection details  *(Slice 2)*
devhub app forward <name>             # SPDY port-forward  *(Slice 2)*

devhub workspace list                 # *(Slice 4)*
devhub workspace create --repo <url>  # *(Slice 4)*
devhub workspace delete <name>        # *(Slice 4)*
```

Auth flow: `auth login` signs in with email/password → creates a named API key via Better-Auth → stores key + server URL in `~/.devhub/config.json`. Subsequent commands send `Authorization: Bearer <key>`.

Port-forward (Slice 2): API returns pod name + port info; CLI does SPDY port-forward directly (ported from `/home/serkan/kdev/internal/forward.go`). Simple table output only (no Bubbletea TUI).

---

## Postgres Schema (packages/db/)

K8s is the source of truth for resources. Postgres stores membership/audit data.

### auth.prisma (managed by `better-auth generate`)

Key models: `User`, `Session` (with `activeOrganizationId`), `Account`, `Verification`, `Apikey`, `Organization`, `Member`, `Invitation`.

> **Important:** Never hand-edit `auth.prisma`. Always regenerate with:
> ```bash
> cd packages/auth
> env $(cat ../../apps/server/.env | grep -v '^#' | xargs) \
>   pnpm dlx @better-auth/cli generate \
>   --config src/index.ts \
>   --output ../db/prisma/schema/auth.prisma
> ```

### platform.prisma

```prisma
model AuditLog {
  id         String   @id @default(cuid())
  userId     String
  action     String   // "env.create" | "env.delete" | "env.member.add" | "env.member.remove" | "env.member.leave"
  resourceId String   // environment name
  metadata   Json?    // additional context (ownerEmail, memberId, role, etc.)
  createdAt  DateTime @default(now())

  @@index([userId])
  @@index([resourceId])
  @@map("audit_log")
}

model Environment {
  envName String @id        // matches DeveloperEnvironment CR name
  orgId   String @unique    // Better-Auth Organization id
  
  @@map("environment")
}
```

> `Environment` is the bridge between the K8s CR name and the Better-Auth Organization. It allows looking up membership for any environment by name.

---

## Delivery Slices

### Slice 1 — Developer Environments ✅ DONE

- Operator: `DeveloperEnvironment` CRD (cluster-scoped) + reconciler (Namespace + NetworkPolicy)
- DB: `AuditLog`, `Environment` models; Better-Auth organization + apiKey + admin plugins
- API: `environments` router (list, create, delete, getStatus, listMembers, addMember, removeMember, leaveEnvironment)
- Web: `/environments` page for all users; member panel; active org header switcher
- CLI: `devhub auth login/logout` + `devhub env` commands including member management

### Slice 2 — App Templates + Instances (builtin presets)

- Operator: `AppTemplate` CRD (builtin source type) + `AppInstance` CRD + reconcilers
- Port kdev's 8 templates: postgres, redis, mongodb, mysql, nats, rabbitmq, elasticsearch, minio
- API: `appTemplates` + `appInstances` routers (scoped to active org's environment namespace)
- Web: `/templates` (platform admin), `/dashboard`, `/instances/new` pages
- CLI: `devhub app` commands

### Slice 3 — Custom AppTemplates (Helm + manifest)

- Operator: `helm` and `manifest` source types in AppTemplate reconciler
- Web: template creation form with source type selector

### Slice 4 — Workspace integration

- API: `workspaces` router (Workspace CRD already exists in operator)
- Web: `/workspaces` page (scoped to active org)
- CLI: `devhub workspace` commands

---

## Verification Plan

- **Operator:** `make test` in `apps/operator/`; apply sample CR → verify namespace + NetworkPolicy created; delete CR → verify namespace garbage-collected
- **API:** tRPC procedures — verify membership enforcement (member cannot add others; non-owner cannot delete)
- **Web:** Log in → create environment → invite another user → switch active org via header → verify scoping works
- **CLI:** `devhub auth login` → `devhub env create test` → `devhub env members test` → `devhub env add-member test --email x@y.com` → `devhub env delete test`
- **End-to-end:** User A creates env → invites User B → B logs in, sees env in switcher, sets it active → B deploys AppInstance (Slice 2) → A sees it in dashboard
