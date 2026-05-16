# devhub UI — follow-ups after Claude Design milestone

Items intentionally **deferred** from the current implementation plan. Use this as the input for the next planning round once the Claude Design milestone (M1) is shipped. Each item lists what's needed, why we deferred it, and a rough sense of complexity (S/M/L/XL).

> **Context.** M1 ports the design (`docs/design/devhub-dashboard/`) end-to-end: foundation tokens + primitives + icons, sidebar shell, Activity-first dashboard, re-skinned list pages, detail pages with stubbed-data tabs, onboarding/audit/settings, and a minimum tRPC stub surface. M1 deliberately stops at "the UI is in place but some tabs render mock data" so we can ship a coherent visual milestone without blocking on operator changes.

## 1. Pod log streaming — XL

**What**: real-time tail of pod logs in the Logs tab on `/app-instances/[name]` and `/workspaces/[name]`. Follow / pause, container picker (multi-container support), download as `.log`, time-range scrub for historical lines.

**Why deferred**: streaming requires a different transport than the rest of our tRPC routes — either a WebSocket subscription or a Server-Sent-Events endpoint. Needs design work on the API server (Hono SSE handler or a tRPC subscription via `httpSubscriptionLink`), permissions (server SA already has `secrets:get`; needs `pods/log` access in the dev namespace), and a client-side viewer component with virtualized scroll for long sessions.

**Needs**:
- RBAC: add `pods, pods/log` (verbs: `get`, `list`, `watch`) to `devhub-server` ClusterRole — scoped to dev namespaces ideally via per-namespace RoleBindings; alternatively cluster-wide if we accept the broader trust model.
- Server: streaming endpoint. Easiest path is a Hono SSE route at `/api/logs/:namespace/:pod?container=…&follow=1` that pipes from `@kubernetes/client-node`'s `Log.log()` method, with auth + membership check up front. tRPC keeps the metadata procedures (`appInstance.logs.list-pods`, `.get-historical`).
- Client: log viewer component with virtualized scrolling, follow toggle, pause-on-scrollback, line search/highlight.
- Operator: no change.

**Touches**: `packages/api/src/`, `apps/server/src/`, `apps/web/src/app/{app-instances,workspaces}/[name]/`, `packages/charts/devhub/charts/server/templates/rbac.yaml` (+ homelab `rbac.yaml`).

---

## 2. Kubernetes events feed — M

**What**: Events tab on every detail page shows recent `corev1.Event` rows scoped to the object (and its child pods). Type chip (Normal/Warning), reason, message, age, count.

**Why deferred**: needs RBAC + a new tRPC procedure but no streaming. Stubbed in M1 to render an empty state.

**Needs**:
- RBAC: `events, events.k8s.io/events` (verbs: `get`, `list`, `watch`) on `devhub-server` ClusterRole.
- tRPC: `appInstance.events({ name })`, `workspace.events({ name })`, `environment.events({ name })`. Each runs a single `listNamespacedEvent` with `fieldSelector: involvedObject.name=<name>` plus a second call for child pods (selectable via deployment label match).
- Client: replace the stub `[]` and the "Coming soon" empty state in the Events tab.

**Touches**: `packages/api/src/routers/*.ts`, both RBAC files.

---

## 3. Restart for AppInstance and Workspace — S

**What**: "Restart" button on detail pages performs `kubectl rollout restart deployment/<name>`. Currently a no-op + toast.

**Why deferred**: small but operator-touching; needs a tRPC procedure that patches the Deployment template annotation `kubectl.kubernetes.io/restartedAt`.

**Needs**:
- RBAC: `deployments` already has `patch` in operator's ClusterRole; the *server* ClusterRole needs `apps/deployments` (verbs: `get`, `patch`) added (scoped to dev namespaces same as secrets).
- tRPC: `appInstance.restart({ name })`, `workspace.restart({ name })`. Both patch the relevant Deployment's `spec.template.metadata.annotations` with a fresh timestamp.
- Client: turn the stub call into a real one and watch the result via the existing list-refetch.

**Touches**: `packages/api/src/routers/{app-instances,workspaces}.ts`, RBAC.

---

## 4. AppTemplate edit — M

**What**: `/templates/[name]` admin Edit form actually persists. Currently a no-op stub.

**Why deferred**: the discriminated-union shape of the create form (`sourceType` ∈ builtin/fields/helm/manifest) needs to round-trip cleanly through the update procedure, and we want to be conservative about whether changing `source.builtin.preset` mid-life is even allowed (it isn't — it changes what the operator deploys).

**Needs**:
- tRPC: `appTemplate.update` with a Zod input mirroring `create`. Reject changes to `source.<kind>` (only allow editing displayName/description/needsPassword/expose plus per-source-type body except the discriminator itself).
- Operator: confirm the AppTemplate controller re-validates after spec updates (it already should via the `Available` condition).
- Client: wire the existing edit form to the new procedure.

**Touches**: `packages/api/src/routers/app-templates.ts`, `apps/web/src/app/templates/[name]/`.

---

## 5. Pod metrics on workspaces + instances — M

**What**: surface CPU/memory of the running pod on detail pages and (eventually) auto-suspend idle workspaces. Today the detail pages show storage but no live resource usage.

**Why deferred**: requires metrics-server in the cluster and a new tRPC procedure to read `metrics.k8s.io/v1beta1/PodMetrics`. Optional for v1 of the UI.

**Needs**:
- Cluster prereq: metrics-server installed (document in chart README; don't ship in chart — too opinionated).
- RBAC: `metrics.k8s.io/pods` (`get`, `list`) on devhub-server.
- tRPC: `appInstance.metrics({ name })`, `workspace.metrics({ name })` returning `{ cpu, memory }` per container, plus a top-level sum.
- Client: replace the stub `null` and the "Coming soon" copy in detail pages.
- (Stretch) Auto-suspend: an operator-side controller that scales Workspaces to 0 after N minutes of zero CPU+network. Out of scope for this follow-up; separate design.

**Touches**: `packages/api/src/routers/`, RBAC, detail page Overview tabs.

---

## 6. Email invites for non-existing users — M

**What**: today `environment.addMember({ email })` fails with `NOT_FOUND` if the email doesn't match an existing `user` row. The design's Environment detail page assumes a "send invite" flow that creates an `invitation` row, emails the user, and on signup auto-joins them to the org.

**Why deferred**: needs email transport (Mailpit dev / SES prod), invitation token storage + expiry, signup-time invitation acceptance. The `invitation` Prisma table already exists (used by Better-Auth's org plugin); needs wiring.

**Needs**:
- Server: `environment.invite({ envName, email, role })` creates an `invitation` row with token + 7d expiry, sends an email via the (TBD) mailer.
- Better-Auth wiring: on signup or first sign-in, accept any pending invitation matching the user's email and create the matching `member` row.
- Client: replace "add by existing email" with "invite by email"; show pending invitations list in the env detail page; allow revoke.
- Mailer: pick a transport. Mailpit is already in the cluster for dev; production needs SES/Postmark/Resend config.

**Touches**: `packages/api/src/routers/environments.ts`, `packages/auth/src/index.ts`, new email templates, possibly a small `mailer` package.

---

## 7. Workspace edit-after-create — M

**What**: edit repos, replace SSH key, adjust resources after creation. Today's Workspace flow only supports create + delete; the detail page (M1) has a Repos tab that shows the list but can't mutate it.

**Why deferred**: requires a `workspace.update` procedure that patches the Workspace CR, plus thinking about whether changing repos triggers re-clone (operator behavior), and whether the running pod survives the update.

**Needs**:
- Operator: confirm Workspace controller behavior on spec updates — does it restart the pod, re-clone repos, or leave existing repos in place? Likely needs a small change to handle the "add a new repo" case without nuking existing clones.
- tRPC: `workspace.update({ name, repos?, sshKey?, resources? })`.
- Client: edit affordances on the Repos tab; SSH key replace UI (similar to today's create modal); resource adjustment form.

**Touches**: `apps/operator/internal/controller/workspace_controller.go`, `packages/api/src/routers/workspaces.ts`, `apps/web/src/app/workspaces/[name]/`.

---

## 8. Audit log polish — S

**What**: M1 ships a real `audit.list` reading from `prisma.auditLog`. Follow-up improvements:

- Pagination (today returns everything).
- Filter UI on the `/audit` page (by actor, by action, by date range).
- Retention policy / archival job (drop entries older than N days).
- Surface auditLog entries inside the Environment detail page's "Activity" section.

**Why deferred**: not blocking; M1 just needs the basic list working.

**Complexity**: S each.

---

## 9. Notification bell wiring — M

**What**: topbar bell icon shows pending notifications (failed instance, invitation accepted, etc.). Currently a static decoration.

**Why deferred**: needs a notification model (in-app inbox in Postgres, with read/unread state) and producers across the operator (event emission) and the API server (e.g. on member added).

**Needs**:
- DB: `Notification` table — `userId`, `kind`, `title`, `body`, `link`, `readAt`, `createdAt`.
- Server: tRPC `notification.list`, `.markRead`, `.markAllRead`.
- Producers: hooks in existing mutations + a periodic job that scans for unhealthy instances and emits notifications.
- Client: dropdown panel from the bell, badge for unread count.

**Touches**: `packages/db/prisma/schema.prisma`, `packages/api/src/routers/`, `apps/web/src/components/shell/topbar.tsx`.

---

## 10. Settings page completion — S to M

**What**: `/settings` ships in M1 as a stub showing profile + theme + sign-out + "coming soon" cards. Real items:

- Edit profile name (`user.update`).
- API tokens — generate / list / revoke. Personal API tokens for users wanting to drive devhub from CI.
- Notification preferences (which events trigger an email).
- Keyboard shortcuts reference modal (the design's UserMenu links to one).

**Why deferred**: each is a separate feature; M1 only needs the screen to exist.

**Complexity**: profile edit S; API tokens M; notification prefs S (depends on §9); shortcuts modal S.

---

## 11. Workspace SSH-key surface — S

**What**: the detail page shows the SSH key fingerprint ("Configured" / "Not configured"). For full parity with the design, also support:

- Showing the corresponding *public* key (so a user can paste it into GitHub) — requires the operator/secret to store the public half alongside the private half, OR computing it server-side.
- Generate-on-the-fly: a button that generates a new ed25519 keypair, writes the secret, returns the public key for copy.
- Per-repo SSH config (currently one key for all repos).

**Why deferred**: the create flow accepts a private key but doesn't surface or derive the public half today; the operator just mounts the secret.

**Touches**: `packages/api/src/routers/workspaces.ts`, possibly the operator if we want it to derive + persist the public half.

---

## 12. Deploy form — advanced env override — S

**What**: the deploy form in M1 has name + storage override only. Design mentions an "advanced" toggle for env-var overrides that we're not implementing. Future: let developers override individual env vars per-instance (e.g. point a postgres instance at a non-default volume size).

**Why deferred**: requires CRD changes — `AppInstance.spec` currently only has `templateRef` and `storage`. Would need to add an `envOverrides` map and operator support for merging.

**Touches**: `apps/operator/api/v1alpha1/appinstance_types.go`, controller logic, deploy form UI.

---

## 13. Mobile / tablet polish — M

**What**: M1 is desktop-first. The sidebar takes 232 px and the dashboard's two-column grid breaks under ~900 px.

**Why deferred**: explicit decision in the brief. Tablet must remain usable; mobile is graceful-degrade only.

**Needs**:
- Sidebar collapses to icons + overlay drawer at < 1024 px.
- Two-column grids stack at < 900 px.
- Detail page tabs scroll horizontally instead of wrapping.
- Modals become full-screen sheets at < 640 px.

**Touches**: all shell + page components. Easier as a single dedicated pass than woven through M1.

---

## 14. Topology graph — n/a (explicitly excluded)

**What**: the radial topology graph from dashboard variant A (Status-first).

**Why deferred**: user direction. Excluded from M1 entirely. If the team later wants it, design source is in `docs/design/devhub-dashboard/src/dashboards.jsx` (`Topology` component).

**Status**: flagged here so we remember the decision; not a planned follow-up unless someone explicitly asks.

---

## 15. Status-first and Action-first dashboards — n/a (chose variant B)

**What**: the design ships three dashboard variants. M1 picks B (Activity-first). The other two designs remain in the source for reference.

**Why deferred**: user direction. If we ever want a "user-selectable dashboard layout" feature, the other two variants are mostly ready to port.

---

## 16. Multi-cluster — XL (architectural)

**What**: today devhub runs in one cluster. Multi-cluster (one control plane managing many "data" clusters) is a different system architecture and is not on any roadmap I've seen documented.

**Status**: noted for completeness only. Anything beyond a passing mention is out of scope for the follow-up planning round.

---

## Cross-cutting prerequisites for the follow-up

Several of the above share infrastructure:

| Prereq | Required by |
|---|---|
| Server SA gains `pods`, `pods/log`, `events`, `deployments` (patch), `metrics.k8s.io/pods` | §1, §2, §3, §5 |
| Pick + wire an email transport (Mailpit dev / SES prod) | §6, §9 |
| Notification table + tRPC router | §9, parts of §10 |
| Decision: per-namespace RoleBindings vs broader ClusterRole | §1, §2, §3, §5 (security boundary) |

Recommend §1 (logs) + §2 (events) + §3 (restart) as a single "Detail-page reality" milestone, since they share RBAC + are the highest-value gaps from a developer's POV. §6 (invites) + §9 (notifications) cluster naturally as a "Collaboration" milestone since they share the email transport choice.
