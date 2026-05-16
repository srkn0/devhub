# devhub — UI design brief

This brief is for an AI design tool ("Claude Design") that will generate UI mockups for **devhub**. The primary deliverable is a **dashboard**, but the brief covers the full UI so the dashboard fits a coherent application. Nothing in here is final — treat the requirements as direction, and feel free to combine, split, or rename screens where it improves the experience.

---

## 1. Product summary

**devhub** is a Kubernetes-based developer self-service platform. It gives every developer (and team) a private, sandboxed Kubernetes namespace where they can:

- **Spin up backing services** (Postgres, MySQL, MongoDB, Redis, NATS, RabbitMQ, Elasticsearch, MinIO, custom container images, Helm charts, raw manifests) from a curated catalog.
- **Open a cloud workspace** — a [code-server](https://github.com/coder/code-server) IDE in the browser, with the developer's git repos already cloned and an SSH key already mounted.
- **Reach those services from inside the workspace** via in-cluster DNS (`postgres.devhub-alice.svc.cluster.local`), or via a public URL for HTTP-exposed services (e.g. MinIO console).

Developers never get a kubeconfig. Everything happens through the web UI. Operations are mediated by a privileged backend that talks to the Kubernetes API on the user's behalf, after checking membership and roles.

Multi-tenancy is built on **Better-Auth** organizations. Each `DeveloperEnvironment` (a cluster-scoped Kubernetes Custom Resource) maps 1:1 to a Better-Auth `organization`. Membership and roles live in a Postgres table; "active environment" is just the user's currently-selected organization stored in the session.

The system is split into three deployables:

| Component | Stack | Role |
|---|---|---|
| **Operator** | Go / kubebuilder | Watches CRDs (`DeveloperEnvironment`, `AppTemplate`, `AppInstance`, `Workspace`) and reconciles Deployments, Services, PVCs, Secrets, HTTPRoutes, NetworkPolicies. |
| **Server** | Hono + tRPC + Prisma | Authenticated HTTP API that wraps the Kubernetes API and the Postgres tables (users, members, orgs, audit log). |
| **Web** | Next.js (App Router) + Tailwind + shadcn/ui | The UI you're designing. Talks to the server over tRPC. |

---

## 2. Personas

### 2.1 Developer (primary persona)

A backend / fullstack engineer who needs a Postgres, Redis, and their team's microservice repo cloned somewhere they can `pnpm dev`. They sign in, switch to their team's environment, and want to:

- See their workspaces and click **one button** to open the IDE in a new tab.
- Deploy a Postgres from a template, copy the `DATABASE_URL` into their app's `.env`.
- When something breaks, **inspect** the instance: what phase is it in, what does the operator say, what do the logs say, what events did Kubernetes emit.
- Delete things they no longer need without fear of nuking a teammate's workspace.

Tone: technical, impatient. Treats this like a dev tool, not a SaaS dashboard.

### 2.2 Team lead / environment owner

The person who *creates* a `DeveloperEnvironment` and adds teammates to it. Cares about:

- Inviting users by email and assigning roles (`owner` / `admin` / `member`).
- Removing teammates who have left the team.
- Seeing what's running in their environment, who created what, whether anything is failing.
- Deleting the whole environment when a project sunsets.

Cannot leave their own environment — has to delete it instead.

### 2.3 Platform admin

A platform / infra engineer who manages the **catalog**: which templates appear in the "Deploy App" picker for everyone. They:

- Create `AppTemplate`s (builtin presets, custom images, Helm charts, raw manifests).
- Edit templates to fix typos, bump image versions, tweak default resources.
- Mark templates as available / disabled.
- Look across all environments to spot fleet-wide issues.

Identified by `user.role === "admin"` in the Better-Auth user record. Sees the **Templates** nav entry; other users don't.

### 2.4 First-time visitor (no active env)

Brand-new user who has signed up but hasn't been added to any environment yet. Currently the UI says "No active environment selected" and offers no path forward — this is the worst persona experience today. They should land on a **welcoming empty state** with three concrete next steps: "ask your team lead to invite you", "create your own environment", or "switch active environment" (if they have one but it isn't selected).

---

## 3. Core domain concepts

These four Custom Resources are the entire data model. Every screen surfaces one or more of them.

### 3.1 DeveloperEnvironment (`devenv`)

Cluster-scoped. Represents an isolated workspace for a team or a person. Creating one provisions a Kubernetes namespace (`devhub-{name}`) plus a NetworkPolicy that allows DNS + HTTPS egress but blocks lateral traffic.

| Field | Type | Notes |
|---|---|---|
| `metadata.name` | string | URL-safe slug, also the namespace suffix. |
| `spec.ownerEmail` | string | Email of the owner. Required, validated as email. |
| `status.phase` | enum | `Provisioning` / `Ready` / `Terminating` / `Failed`. |
| `status.namespaceName` | string | The actual K8s namespace, e.g. `devhub-alice`. |
| `status.conditions[]` | `metav1.Condition[]` | Standard K8s conditions. Types observed: `Available`, `Degraded`. |

**Lifecycle**: `Provisioning` → `Ready` (namespace + RBAC created) → `Terminating` (on delete) → gone. `Failed` if reconcile errors persist.

**Postgres side**: a corresponding `organization` row (Better-Auth) and an `environment` row (`envName` ↔ `orgId`) are inserted at create time. `member` rows hold (user, org, role) tuples.

### 3.2 AppTemplate (`apptmpl`)

Cluster-scoped, **admin-only**. A blueprint that a developer can deploy as an `AppInstance`. Four mutually-exclusive source types:

| Source | Required fields | Notes |
|---|---|---|
| `builtin` | `preset` ∈ {postgres, mysql, mongodb, redis, nats, rabbitmq, elasticsearch, minio} | Operator knows how to render the Deployment + Service + Secret. |
| `fields` | `image`, optional `ports[]`, `env[]`, `storage`, `resources{cpu,memory}` | Hand-built generic deployment from raw fields. |
| `helm` | `repo`, `chart`, optional `version`, `values` (YAML string) | Operator runs `helm upgrade --install` in the dev namespace. |
| `manifest` | `inline` (raw YAML string) | Operator applies the YAML as-is. |

Shared fields:

| Field | Type | Notes |
|---|---|---|
| `metadata.name` | string | URL-safe slug, used by `AppInstance.spec.templateRef`. |
| `spec.displayName` | string | Human-readable name shown in the catalog. |
| `spec.description` | string | Free-text help shown next to the deploy button. |
| `spec.needsPassword` | bool | If true, the operator generates a random password and stores it in the credentials secret. |
| `spec.expose` | `{httpPort, path?}` | Opt-in HTTP exposure via `HTTPRoute`. Builtins without an explicit `expose` use a sensible default (e.g. minio:9001, rabbitmq:15672). TCP services (postgres, mysql, redis, mongodb) are intentionally never auto-exposed. |
| `status.conditions[]` | `metav1.Condition[]` | `Available` condition gates whether the template can be deployed. No `phase` field — availability is condition-driven. |

### 3.3 AppInstance (`appinst`)

Namespaced to the dev namespace. A running deployment of an `AppTemplate`.

| Field | Type | Notes |
|---|---|---|
| `metadata.name` | string | URL-safe slug, used as the Deployment / Service / PVC name. |
| `metadata.namespace` | string | The dev namespace (`devhub-{env}`). |
| `spec.templateRef` | string | Name of the `AppTemplate` to deploy. |
| `spec.storage` | string | Optional override for PVC size (e.g. `"2Gi"`). Only meaningful for templates that use storage. |
| `status.phase` | enum | `Provisioning` / `Ready` / `Terminating` / `Failed`. |
| `status.ready` | bool | Mirrors the Deployment's `Available` condition. |
| `status.credentialsSecret` | string | Name of a K8s Secret holding env-style credentials. Empty if the template doesn't need credentials. |
| `status.url` | string | Public URL — only set when the template has `expose` (HTTP-exposed). Empty for TCP services. |
| `status.conditions[]` | `metav1.Condition[]` | Operator-emitted reconciliation messages. |

**Credentials secret shape** (when present), keyed for direct copy-paste into a `.env`:

- `postgres`: `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `POSTGRES_HOST`, `POSTGRES_PORT`, `DATABASE_URL`
- `mysql`: `MYSQL_ROOT_PASSWORD`, `MYSQL_HOST`, `MYSQL_PORT`, `DATABASE_URL`
- `mongodb`: `MONGO_INITDB_ROOT_USERNAME`, `MONGO_INITDB_ROOT_PASSWORD`, `MONGO_HOST`, `MONGO_PORT`, `MONGODB_URL`
- `rabbitmq`: `RABBITMQ_DEFAULT_USER`, `RABBITMQ_DEFAULT_PASS`, `RABBITMQ_HOST`, `RABBITMQ_PORT`, `RABBITMQ_URL`
- `minio`: `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD`, `MINIO_HOST`, `MINIO_PORT`, `MINIO_ENDPOINT`
- `redis`, `nats`, `elasticsearch`: no credentials secret (no auth), URL is `<scheme>://<name>.<ns>.svc.cluster.local:<port>`

### 3.4 Workspace

Namespaced to the dev namespace. A code-server (browser VS Code) pod with the user's git repos cloned and an SSH key mounted.

| Field | Type | Notes |
|---|---|---|
| `metadata.name` | string | URL-safe slug. |
| `spec.repositories[].url` | string | Git URLs to clone on startup. |
| `spec.sshKeySecretRef.name` | string | Optional. Name of a Secret holding `id_ed25519` for private repos. |
| `spec.resources.cpu` / `.memory` | string | Optional CPU/memory requests. |
| `status.phase` | string | Free-form (`Provisioning` / `Ready`). |
| `status.ready` | bool | True once the code-server pod responds on its health probe. |
| `status.url` | string | Public URL for the IDE. Format: `https://{name}-{namespace}.{baseDomain}/`. |
| `status.conditions[]` | `metav1.Condition[]` | Operator-emitted condition messages. |

---

## 4. Today's UI — quick screen tour

What ships today, screen by screen. Read this as "the starting line" — most of these screens need a rethink. **There is no detail / inspection page for any object today.** Every list is the only view.

### `/` — Home / overview

Auth-gated. If signed out, redirects to `/login`. If signed in but no active environment, shows a dashed-line "No active environment selected" panel and stops.

Otherwise renders:

- **Active environment card** — name (mono font) + the K8s namespace (`devhub-alice`).
- **Three stat tiles** — counts of environments, app instances, workspaces.
- **Two "Recent" cards** (side-by-side on desktop):
  - "Recent App Instances" (top 5 by createdAt): name + phase badge + connection URL (truncated, no copy button on this view).
  - "Recent Workspaces" (top 5): name + phase badge + clickable URL.
- "View all" link in each card to the full list page.

Visually utilitarian. No quick actions, no events, no errors surfaced, no member info.

### `/environments`

Auth-gated, available to anyone. Shows the user's environments as an expandable table:

- Columns: Name (with `active` chip if it's the currently-selected org), Your Role (owner/admin/member chip), Namespace, Phase, Members count, Created, Delete button (owner-only).
- Clicking a row expands an inline panel with the member list: rows of email/name/role with add-member form (admin+) and remove buttons.
- "Leave environment" button shown to non-owners inside the panel.
- "New Environment" button opens a modal asking only for a slug-style name.

Member management is functional but cramped. There's no way to invite a user who doesn't already exist in the system — `addMember` requires the email to match an existing `user` row.

### `/app-instances`

Auth-gated. Three-column responsive grid of cards. Each card:

- Name (title), template ref (subtitle), trash icon (instant delete — **no confirmation**).
- Phase, with a `Credentials` toggle button below if `credentialsSecret` is present. Toggle reveals a `<pre>` blob of `KEY=VALUE` lines from the secret (passwords in plaintext).
- "Connect" row with the cluster-internal connection URL + copy button (good).
- "Open" row with the external URL + copy button, only if `status.url` is set.

"Deploy App" button links to `/instances/new`.

### `/instances/new`

Auth-gated. Two-step deploy form:

1. **Choose a template** — a 2-column grid of selectable cards, each card shows the template's displayName + preset slug. No description, no preview, no hint about ports / what gets deployed.
2. **Name your instance** — a slug-validated input + Deploy button. On success, navigates back to `/app-instances`.

No storage override field even though the CRD supports it. No advanced toggle.

### `/workspaces`

Auth-gated. Single-row table:

- Columns: Name, Repos (comma-joined URLs), Phase, URL (`open` link), Created, Delete.
- "New Workspace" button opens a modal with: name input, dynamic repos list (1+), optional SSH-key textarea.
- Delete uses a confirmation modal (correctly).

Once a workspace exists, there is no way to see anything else about it — no SSH key fingerprint, no pod status, no logs, no events, no resource usage, no quick-restart, no edit.

### `/templates`

Admin-only. If non-admin, redirects to `/`. Shows:

- "New Template" button that toggles an inline create form (not a modal — a big card that expands).
- Form has top-level fields (name, displayName, description, needsPassword), a 4-tab source-type picker (Builtin / Custom Image / Helm Chart / Raw Manifest), and per-tab fields matching the CRD source types.
- Below the form: a grid of cards. Each card: displayName, name (slug), description, source-type badge, preset/image/chart badge as relevant, "Available" / "Unavailable" status, trash icon.

There is no detail view, no edit. Fixing a typo means delete + recreate.

### `/login`

Public. Toggles between Sign In and Sign Up forms (email/password, Better-Auth). On success, navigates to `/`.

### Header

Horizontal top bar across every screen:

- Logo / Home link (no logo image today — just the text "Home").
- Nav links: `Home`, `Environments` (signed-in), `Instances` (signed-in), `Workspaces` (signed-in), `Templates` (admin-only).
- **OrgSwitcher**: a small dropdown next to nav that shows the active environment name (mono font). Clicking lists the user's envs; selecting one calls Better-Auth's `setActive`.
- **ModeToggle** (light/dark) and **UserMenu** on the right. UserMenu shows the user's name; opening it shows email + Sign Out button. No "Settings" entry, no "Account" page.

No breadcrumbs. No global search. No notification area.

---

## 5. Identified UX gaps

The big-picture problems the redesign should solve. Each gap is a missing capability the design should account for. Some need new backend procedures (called out where relevant); the designer should mock them as if they exist.

1. **No detail / inspection views.** Every object is one row or card in a list, and the only action is delete. There's no "click into this instance and see everything about it" surface. Every CRD has `status.conditions[]` with operator-emitted reconciliation messages — invisible today.

2. **No edit-after-create for AppTemplates.** Admins can only delete + recreate. The CRD supports update; the UI doesn't expose it.

3. **No logs for AppInstance or Workspace pods.** When a workspace pod crash-loops, the developer has no way to know why without `kubectl` access (which they don't have). Same for failed AppInstance pods. **Gap to fill**: a backend procedure that streams pod logs by namespace + label-selector. Design should include a logs viewer with follow / pause / time-range scrubbing.

4. **No Kubernetes events.** The operator records useful Events (`kubectl get events` shows them). They are not exposed to the UI. **Gap to fill**: a procedure that returns recent events for a given object. Design should include an "Events" tab on every detail view.

5. **No condition messages surfaced.** Conditions like `Available=False, Reason="ImagePullBackOff", Message="..."` carry the single most useful diagnostic info for a struggling object. The UI must surface them on detail views.

6. **No live status / phase polling.** Lists snapshot once. Users F5 to see provisioning → ready transitions. Design should assume the data refreshes (every 5 s for in-progress objects, slower when idle) and show transient states gracefully.

7. **Credentials display is a plaintext blob.** No per-key reveal, no per-key copy, no masked passwords with eye-toggle. Designer should rethink: cards per credential key, copy-to-clipboard per key, mask the password fields.

8. **AppInstance delete is one click.** Should be a confirm dialog like Workspace delete. Trivial but designer should reflect it.

9. **Member management is buried.** Inside an expandable row. For Team Leads who frequently invite/remove people, this needs to be a first-class section on the Environment detail page. Also: the system can't invite users who don't already exist (no email-invite flow yet) — designer can mock a future email-invite UI.

10. **No onboarding for first-time visitors.** The "no active environment" state is a dead-end. Should be a designed empty screen with concrete CTAs (see persona 2.4).

11. **No template preview from the deploy form.** When a developer picks a template, they should see what gets deployed: image, ports, what credentials they'll receive, what URL (if any) they'll get.

12. **No global search.** With 10+ instances and 5+ workspaces, finding one needs a search. Cmd+K palette would be a great fit.

13. **No quotas / resource visibility.** We don't surface pod CPU/memory. For a workspace that should auto-suspend after idle, knowing the pod's recent activity matters. **Gap to fill**: pod metrics via metrics-server. Optional for v1.

14. **No audit log surface.** The `auditLog` Prisma table records `env.create`, `env.member.add`, etc. — never shown to users. A simple "Recent activity in this environment" feed on the Environment detail page would be valuable.

15. **No clear active-environment context.** The OrgSwitcher chip is small and easy to miss. Every screen except the home page should make it obvious *which* environment's data is being shown.

16. **Header gets crowded.** Five nav links + OrgSwitcher + ModeToggle + UserMenu. For mobile (even though we're desktop-first) and for the visual rhythm, consider a sidebar layout instead of top nav.

---

## 6. Information architecture proposal

This is a starting point — the designer can rearrange. The key idea: every list page gets a corresponding detail page at `/<thing>/[name]`.

```
/                              Dashboard (primary deliverable)
/login                         Auth (existing, leave alone)
/onboarding                    First-time-visitor empty state

/environments                  List user's environments
/environments/[name]           Detail: members, conditions, contents, danger zone

/workspaces                    List workspaces in active env
/workspaces/[name]             Detail: status, repos, SSH key, pod info, events, logs
/workspaces/new                Create form (could stay a modal — designer's call)

/app-instances                 List AppInstances in active env
/app-instances/[name]          Detail: status, credentials, connection, events, logs
/app-instances/new             Existing /instances/new — rename to live under app-instances

/templates                     List templates (visible to developers as a catalog,
                               admin actions visible to admins)
/templates/[name]              Detail: spec, deployed-count, edit (admin)
/templates/new                 Create form (admin)

/settings                      User profile, theme — future, can be a stub for now
```

Layout suggestion (designer can override): a **left sidebar** with the five primary destinations + the active-env switcher at the top, freeing the top bar for breadcrumbs, search, and user menu. The current horizontal nav is fine functionally but doesn't scale visually as we add screens.

---

## 7. Per-screen requirements

For each screen below: **user goal**, **what to surface**, **actions**, **data fields**, **states**.

### 7.1 Dashboard (`/`) — **primary Claude Design deliverable**

**Persona focus**: Developer (every visit), Team lead (occasional check-in), First-time visitor (empty-state experience).

**User goal**: "Show me the state of my world right now and let me get to the things I use most in one click."

**What to surface**:

- Active environment summary: name, namespace, member count, your role.
- Quick actions panel: "Open my workspace" (jumps to the most-recently-touched Workspace's URL), "Deploy app" (→ `/app-instances/new`), "New workspace" (modal).
- Workspaces panel: every workspace in the active env with phase, status pill, an "Open" button. Maybe 3–5 visible with "view all" at the bottom.
- App Instances panel: every instance with phase, template name, connection URL or external URL, quick "Copy connection" affordance.
- Recent activity feed: last 5–10 events from the `auditLog` and (ideally) from K8s — "alice deployed `pg`", "instance `redis` became Ready", "bob added carol as admin". Optional but high-value.
- Health summary banner: if any instance/workspace is `Failed` or stuck in `Provisioning > 5 min`, surface it at the top.

**Actions**: "Deploy app", "New workspace", "Switch environment", "Open workspace".

**Data fields** (existing tRPC):

| Source | Fields used |
|---|---|
| `environment.list` | `name`, `orgId`, `phase`, `memberCount`, `myRole`, `namespaceName` |
| `appInstance.list` | `name`, `templateRef`, `phase`, `ready`, `url`, `connectionURL`, `credentialsSecret`, `createdAt` |
| `workspace.list` | `name`, `repos[]`, `phase`, `ready`, `url`, `createdAt` |
| (gap) | Events feed — would require a new procedure or use of `auditLog` table |

**Empty states**:

- No active env: dedicated onboarding screen (see 7.9), not the dashboard.
- Active env but no workspaces / no instances: friendly card with a "Get started" CTA.
- All workspaces Ready, all instances Ready, no recent activity: still show counts, mark everything as healthy.

**Error states**: tRPC failure shows a toast and an inline "Couldn't load instances" placeholder card with a retry button.

### 7.2 Workspaces

#### List (`/workspaces`)

**Goal**: see my workspaces, open one, create another.

Columns: Name, Repos (truncated, hover to expand), Phase pill, URL (Open button), Created (relative time), kebab menu (Open / Restart / Delete).

Filters: a search input (filter-by-name); a phase filter chip row (All / Ready / Provisioning / Failed).

Actions: "New Workspace" (modal as today). Row click → detail page.

#### Detail (`/workspaces/[name]`)

**Goal**: diagnose, restart, copy URL, see what's mounted.

Sections (tab navigation or stacked, designer's call):

- **Summary header**: name, phase pill, "Open IDE" big button (links to `status.url` in new tab), Restart, Delete.
- **Repos**: list of repo URLs, with a "Add repo" affordance (gap — needs an `update` procedure).
- **SSH key**: "Configured" / "Not configured" pill. If configured, show key fingerprint (last 16 chars of the public key) — not the private key. "Replace" / "Remove" actions (gap).
- **Resources**: CPU/memory requested, pod-level usage if metrics available.
- **Status**: every condition with type / status / reason / lastTransitionTime / message. Color the row red for `Available=False`.
- **Events**: chronological list of K8s events from the namespace, filtered to this workspace (`involvedObject.name == workspace.metadata.name` plus the pod). Each event: type (Normal / Warning), reason, message, age.
- **Logs**: tail of code-server pod logs. Controls: pause / resume tailing, container picker (if multi-container), download.

Empty / error: if the workspace doesn't exist, show a friendly 404 with a back-link to `/workspaces`.

### 7.3 App Instances

#### List (`/app-instances`)

**Goal**: see what services are running, copy a connection string, deploy more.

Layout: card grid (kept from today) or table — designer's call. Each row/card:

- Name, template displayName (link to template detail), phase pill.
- Connection URL with one-click copy.
- External URL (if HTTP-exposed) with "Open" button.
- Kebab menu: Inspect / Copy credentials / Delete (with confirm).

Filters: search by name, filter by template, filter by phase.

Action: "Deploy App" → `/app-instances/new`.

#### Detail (`/app-instances/[name]`)

**Goal**: inspect a single instance — what is it, how do I connect, why is it broken.

Sections:

- **Summary header**: name, template (linked), phase pill, ready badge, age. Actions: Restart, Delete (with confirm).
- **Connection**: connection URL, external URL (if any), credentials (when present) shown as a list of `KEY` rows with mask + reveal toggle + copy button per row. Special-case the `*_URL` / `*_ENDPOINT` keys to put them at the top.
- **Storage**: PVC size (from `spec.storage` or the template default), used vs allocated if metrics available.
- **Status**: condition list (same shape as Workspace).
- **Events**: K8s events scoped to this instance + its pods.
- **Logs**: pod logs viewer.

Empty / 404 / errors: same as Workspaces.

#### Deploy (`/app-instances/new`)

**Goal**: pick a template, name the instance, optionally override storage, deploy.

Steps:

1. **Pick a template**: catalog grid filtered to `available=true`. Each card: displayName, description, source-type badge, what gets deployed (e.g. "PostgreSQL 16, 1Gi storage, internal-only"). Selecting expands an inline preview panel.
2. **Configure**: name input (slug-validated), storage override (if the template uses storage), advanced toggle (env override — gap, future).
3. **Deploy**: button. On success, navigate to the new instance's detail page (not back to the list).

### 7.4 Templates

#### List (`/templates`) — *visible to all signed-in users as a read-only catalog; admin actions only for admins*

**Goal (dev)**: browse the catalog, see what's available, click through to deploy.
**Goal (admin)**: manage the catalog.

Layout: card grid, grouped by source type (Builtin / Custom / Helm / Manifest) or filtered with a chip row.

Card: displayName, name (slug, smaller), description, source-type badge with icon, availability pill, "Used by N instances" count (gap — requires a join), Deploy button (everyone), admin kebab (Edit / Delete) only for admins.

Action for admins: "New Template" → `/templates/new` (was inline today; consider a dedicated page since the form is large).

#### Detail (`/templates/[name]`)

**Goal (dev)**: see exactly what this template deploys before clicking Deploy.
**Goal (admin)**: review and edit the template.

Sections:

- **Summary**: displayName, name, description, source-type badge, availability + condition messages.
- **Spec**: rendered per source type:
  - Builtin: preset, default storage, default ports, what credentials secret keys you'll receive, default exposure.
  - Fields: image, ports table, env table, storage, CPU/memory.
  - Helm: repo, chart, version, values YAML in a syntax-highlighted block.
  - Manifest: inline YAML in a syntax-highlighted block (large).
- **Deployed instances**: list of `AppInstance`s that reference this template, with their env, phase, age.
- **Edit** (admin): in-place edit of all the above, validated like the create form.

#### Create (`/templates/new`) — admin

Same as today but on its own page rather than expanding inline on the list page. Tabbed source-type picker stays; ensure each tab has a "preview before save" step.

### 7.5 Environments

#### List (`/environments`)

**Goal**: see all my environments, switch between them, leave/delete.

Table or card grid: Name (with `active` chip), Your role, Namespace, Phase, Member count, Created. Row click → detail.

#### Detail (`/environments/[name]`)

**Goal (lead)**: manage members; see what's running across this env.
**Goal (developer)**: see who else is on the team; jump to specific instances/workspaces.

Sections:

- **Summary header**: name, namespace, your role, owner email, phase, conditions. Actions: "Set active" (if not active), "Leave" (non-owner), "Delete" (owner).
- **Members**: table of all members with email/name/role, plus add-member input (admin+) and remove buttons. Future: invite-by-email when the user doesn't exist yet.
- **Contents**: a roll-up of all Workspaces and AppInstances in this env, each linkable to its detail page.
- **Activity**: tail of audit-log entries scoped to this env.

### 7.6 Onboarding / no-active-env (`/onboarding` or empty state on `/`)

**Persona**: First-time visitor.

**Goal**: get from "logged in but lost" to "joined an env".

Three CTAs in big cards:

1. **"I'm waiting for an invite"** — instructions: ask your team lead to add you. Show your email so they can copy it. Optionally a "Notify me when added" toggle (future).
2. **"Create my own environment"** — links to a small `name` input → calls `environment.create` and navigates to the new env's detail.
3. **"Switch active environment"** — only shown if the user has memberships but no active org. Lists their envs; clicking one calls `setActive`.

### 7.7 Login (`/login`)

Leave roughly as-is. Designer should refresh the visuals to match the new system but the flow stays: toggle Sign In / Sign Up, email + password, redirect to `/` on success.

### 7.8 User settings (`/settings`) — future stub

Profile (name, email), theme, sign out, future: API tokens, notification prefs. Designer can mock a basic placeholder; full design out of scope.

---

## 8. Cross-cutting concerns

These apply to every screen.

### Phase / status colors

Use this palette consistently for object phases:

| Phase | Color |
|---|---|
| `Ready` | green |
| `Provisioning` | yellow |
| `Failed` | red |
| `Terminating` | gray |
| `Unknown` / fallback | gray |

Also: `Available=False` conditions should be tinted red regardless of the parent phase.

### Real-time refresh

For lists and detail views of objects in `Provisioning`, the UI should refetch every 5 seconds. For `Ready` / `Failed` (steady states), 30 s is fine. Designer should assume this works under the hood; no need for explicit "Refresh" buttons except as a last resort.

### Copy-to-clipboard

Already standardized. Every connection string, credential value, namespace name, URL, and identifier should have a one-click copy. Use a check-mark transition on success (existing pattern).

### Destructive actions

Always confirm. Two patterns:

- **Modal** for high-blast-radius (delete environment, delete workspace).
- **Inline confirm** ("Are you sure?" in-line, click again to confirm) for lower-blast-radius (delete instance, remove member).

Today these are inconsistent — make them coherent.

### Empty states

Every list has an empty state that ① explains what the thing is, ② shows the primary CTA to create the first one, ③ links to relevant docs. Don't show "no data" with no path forward.

### Loading states

Skeleton rows / cards (not just spinners) for lists. Spinners are fine for individual mutations and per-action loading (e.g. a single button).

### Error states

Toast for transient errors (mutation failed). Inline error card for query failures, with a retry button.

### Toasts

Use Sonner (existing). Success toasts for creates / deletes; error toasts for failures with the error message.

### Dark mode

Every screen must work in both light and dark. ModeToggle is global.

### Accessibility

Keyboard-navigable everywhere. Phase pills should not rely on color alone — include a text label and an icon. Logs viewer must be a real scrollable region with keyboard scroll.

### Mobile / responsive

Desktop-first. Tablet (≥ 768 px) must remain usable. Mobile is graceful-degrade — list pages should reflow to single column; detail tabs should stack.

---

## 9. Tech stack & constraints

| Layer | Tech | Notes for the designer |
|---|---|---|
| Framework | Next.js 15 App Router | Server components where possible, client islands for interactive bits. |
| UI primitives | shadcn/ui (Radix under the hood) + Tailwind | Buttons, Cards, Tables, Dialogs, Tabs, Tooltips all exist. Reuse them. |
| Icons | Lucide | Pick from this set rather than introducing a second icon library. |
| Data | TanStack Query 5 via tRPC v11 | Refetches as described above. |
| Auth | Better-Auth (email/password, organizations) | Active org switcher already wired up. |
| State | mostly server state; small amount of local state in components | No Redux / Zustand. |
| Theme | system + light + dark, via `next-themes`. | All three modes must look right. |

### Existing tRPC procedures (what you can rely on)

| Router | Procedure | Inputs | Returns |
|---|---|---|---|
| `environment` | `list` | — | `[{name, ownerEmail, phase, namespaceName, createdAt, memberCount, myRole, orgId}]` |
| `environment` | `create` | `{name}` | `{name, ownerEmail}` |
| `environment` | `delete` | `{name}` | `{deleted}` |
| `environment` | `getStatus` | `{name}` | `{name, phase, namespaceName, conditions[]}` |
| `environment` | `listMembers` | `{name}` | `[{memberId, userId, email, name, role, createdAt}]` |
| `environment` | `addMember` | `{name, email, role}` | `{memberId, email, role}` |
| `environment` | `removeMember` | `{name, memberId}` | `{removed}` |
| `environment` | `leaveEnvironment` | `{name}` | `{left}` |
| `appTemplate` | `list` | — | `[{name, displayName, description, needsPassword, sourceType, preset, image, repo, chart, createdAt, available}]` |
| `appTemplate` | `create` | discriminated union by `sourceType` | `{name}` |
| `appTemplate` | `delete` | `{name}` | `{name}` |
| `appInstance` | `list` | — | `[{name, namespace, templateRef, storage, phase, ready, credentialsSecret, url, connectionURL, createdAt}]` |
| `appInstance` | `create` | `{name, templateRef, storage?}` | `{name, namespace}` |
| `appInstance` | `delete` | `{name}` | `{name}` |
| `appInstance` | `getCredentials` | `{name}` | `Record<string, string>` (decoded secret) |
| `workspace` | `list` | — | `[{name, namespace, repos[], phase, ready, url, createdAt}]` |
| `workspace` | `create` | `{name, repos[], sshKey?}` | `{name, namespace}` |
| `workspace` | `delete` | `{name}` | `{name}` |

### Gaps to assume the engineering team will fill

The design should treat these as if they exist:

- `appInstance.get(name)` — single-object fetch with full status + conditions.
- `workspace.get(name)` — same.
- `appTemplate.get(name)` — same.
- `appTemplate.update(name, …)` — admin update.
- `workspace.update(name, …)` — for edit-repos, edit-resources, replace SSH key.
- `*.events(name)` — recent K8s events scoped to an object.
- `*.logs(name, options)` — pod logs streaming (web socket or polling).
- `*.restart(name)` — issue a Deployment rollout restart.
- `appInstance.metrics(name)` — pod CPU/memory from metrics-server.
- `environment.activity(name)` — slice of the `auditLog` table for this env.

---

## 10. Out of scope

Don't design these (yet):

- Auth provider configuration screens (Better-Auth admin).
- Billing or per-env quotas.
- API tokens / programmatic access management.
- A mobile-first responsive system. Desktop-first; tablet must work; phone can degrade.
- Multi-cluster — devhub is single-cluster today.
- Embedded git diff / PR review UI inside the workspace IDE — that's code-server's domain.

---

## 11. Success criteria

The redesign succeeds if:

- A developer can go from **login → "Open my workspace"** in two clicks.
- A developer can diagnose a `Failed` AppInstance — **why** it failed, what the operator said, what the pod logged — **without leaving the web UI**.
- A platform admin can **edit** an AppTemplate's display name, description, or env vars without delete + recreate.
- A first-time visitor with no environment lands on a screen with **three concrete next steps**, never on a dead end.
- Phase transitions (`Provisioning → Ready`) reflect in the UI within 5–10 seconds, without the user clicking Refresh.
- Every destructive action requires explicit confirmation.
- Every credential and connection string is one click away from the clipboard.
- The dashboard answers the question **"what's the state of my world right now?"** in under three seconds of scanning.

---

## 12. Appendix — quick reference

### Sample object names for mockup data

- Environment names: `alice`, `team-platform`, `acme-staging`, `payments-prod`
- Workspace names: `serkan-dev`, `payments-backend`, `marketing-site`
- AppInstance names: `pg`, `redis-cache`, `minio-storage`, `mongo-1`
- AppTemplate names: `postgres-16`, `redis-7`, `minio`, `internal-rabbit`, `team-blog-helm`
- Phases: stack a few `Provisioning`, mostly `Ready`, one or two `Failed` to make conditions/events visible in mockups.

### Sample connection strings

- `postgres://postgres:hunter2@pg.devhub-alice.svc.cluster.local:5432/pg`
- `redis://redis-cache.devhub-alice.svc.cluster.local:6379`
- `mongodb://admin:hunter2@mongo-1.devhub-alice.svc.cluster.local:27017`
- `http://minio-storage.devhub-alice.svc.cluster.local:9000`

### Sample external URLs

- Workspace: `https://serkan-dev-devhub-alice.apps.example.com/`
- MinIO console: `https://minio-storage-devhub-alice.apps.example.com/`

### Sample condition messages (for mockups)

- `Available=True, Reason=DeploymentReady, Message="Deployment is ready"`
- `Available=False, Reason=ImagePullBackOff, Message="Back-off pulling image \"postgres:99\""`
- `Available=False, Reason=PVCPending, Message="PersistentVolumeClaim \"pg-data\" is pending"`
- `Degraded=True, Reason=Reconciling, Message="waiting for NetworkPolicy to apply"`

### Sample K8s events

- `Normal Scheduled "Successfully assigned devhub-alice/pg-abc123 to node-1"`
- `Warning FailedMount "MountVolume.SetUp failed for volume \"pg-data\": secret \"foo\" not found"`
- `Normal Pulled "Successfully pulled image \"postgres:16\" in 4.2s"`

---

*End of brief. The dashboard is the primary deliverable; treat the other screens as guardrails so the dashboard composes correctly with them.*
