# Slice 4 — Workspace Integration Design Spec

*Date: 2026-05-14*

## Goal

Wire the existing `Workspace` CRD into the API, web UI, and CLI so developers can create and manage vscode-server workspaces scoped to their active environment — with persistent storage, optional git repo cloning via SSH, and CLI port-forwarding for access.

## Architecture

The `Workspace` CRD already exists in the operator. This slice:
1. Refactors and completes the workspace controller (PVC, Service, status phase)
2. Adds a `workspaces` tRPC router to the API
3. Adds a `/workspaces` page to the web UI
4. Adds `devhub workspace` commands to the CLI

Workspaces are scoped to the caller's active environment namespace (same pattern as `AppInstance`). Access is via CLI port-forward for now; Gateway API ingress is a future slice.

---

## Section 1: Operator (controller refactor)

### CRD type changes (`apps/operator/api/v1alpha1/workspace_types.go`)

- **Remove `Branch` from `RepositorySpec`** — keep only `URL string`. Init container does a plain `git clone` (default branch).
- **Add `Phase string` and `Ready bool` to `WorkspaceStatus`** — values: `Provisioning`, `Ready`, `Failed`.

```go
type RepositorySpec struct {
    URL string `json:"url"`
}

type WorkspaceStatus struct {
    Phase      string             `json:"phase,omitempty"`
    Ready      bool               `json:"ready,omitempty"`
    Conditions []metav1.Condition `json:"conditions,omitempty" ...`
}
```

Run `make generate && make manifests` after changes.

### Controller refactor (`apps/operator/internal/controller/workspace_controller.go`)

Refactor to match `AppInstanceReconciler` patterns:

- **Finalizer pattern:** Add finalizer on creation; on deletion, remove finalizer (cascade deletion handles owned resources — Deployment, Service, PVC).
- **Status init:** Set `Provisioning` + `ConditionUnknown` on first observation (same as AppInstance).
- **Resource creation:** Create PVC first, then Deployment, then Service. All owned via `ctrl.SetControllerReference`.
- **Readiness check:** `Deployment.Status.ReadyReplicas > 0` → set `Ready=true`, `Phase=Ready`.
- **Requeue:** `ctrl.Result{RequeueAfter: 10s}` while Provisioning.

### New resources created by the controller

**PVC** (`<name>-config`, in workspace namespace):
- Storage: `20Gi`, `ReadWriteOnce`
- Mounted at `/config` in the code-server container (replaces the current EmptyDir)

**Service** (`<name>`, ClusterIP):
- Port 8443 → 8443 (code-server)
- Selector: `app.kubernetes.io/instance: <workspace-name>`

### workspace_deployment.go refactor

- Remove `repoEnvValue` branch logic — repos are now just URLs, join with `,`
- Remove EmptyDir volume; reference the PVC instead
- SSH init container: `git clone <url>` with no `--branch` flag

### RBAC additions

```go
// +kubebuilder:rbac:groups=core,resources=persistentvolumeclaims,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=services,verbs=get;list;watch;create;update;patch;delete
```

---

## Section 2: API (`packages/api/src/routers/workspaces.ts`)

New router added to `index.ts` as `workspace: workspacesRouter`.

Uses the same `getActiveNamespace` helper pattern as `app-instances.ts` (reads `activeOrganizationId` from session or `x-organization-id` header for CLI callers).

K8s constants: group `devhub.srkn.me`, version `v1alpha1`, plural `workspaces`.

### Procedures

| Procedure | Auth | Input | Description |
|-----------|------|-------|-------------|
| `list` | member | — | Lists all Workspaces in active env namespace. Returns `name`, `repos` (string[]), `phase`, `ready`, `createdAt`. |
| `create` | owner/admin | `name`, `repos` (string[]), `sshKey?` (string) | If `sshKey` provided: creates K8s Secret `<name>-ssh-key` in namespace via `CoreV1Api`. Then creates Workspace CR with `sshKeySecretRef: { name: "<name>-ssh-key" }`. |
| `delete` | owner/admin | `name` | Deletes Workspace CR. Explicitly deletes `<name>-ssh-key` Secret if it exists (API created it, not the controller). |
| `getForwardInfo` | member | `name` | Lists pods in namespace with label `app.kubernetes.io/instance=<name>`, returns first running pod name + `port: 8443` + `namespace`. |

### SSH key Secret format

```yaml
apiVersion: v1
kind: Secret
metadata:
  name: <workspace-name>-ssh-key
  namespace: devhub-<env>
type: Opaque
data:
  id_ed25519: <base64-encoded private key>
```

The init container looks for any file in `/ssh-key/` and copies it — key name `id_ed25519` works with the existing script.

---

## Section 3: Web (`apps/web/src/app/workspaces/`)

### Files

- `page.tsx` — server component wrapper (follows `/environments/page.tsx` pattern)
- `workspaces-client.tsx` — full client component

### List view

Table columns: Name | Repos | Phase | Created | Actions

- **Phase badge:** `Ready` = green, `Provisioning` = yellow, `Failed` = red (same badge style as AppInstance)
- **Actions:** Delete button (owner/admin only, behind confirmation modal)

### Create modal

Triggered by "New Workspace" button (top-right, same as other pages).

Fields:
1. **Name** — text input, pattern `[a-z0-9][a-z0-9-]*`
2. **Repositories** — dynamic list of URL inputs. "Add repo" button appends a new row; each row has a URL input + remove (×) button. Empty list is valid (plain code-server with no repos).
3. **SSH Private Key** — `<textarea>`, optional. Label: "SSH Private Key (optional — required for private repos)". Hint: "Paste your private key (ed25519 recommended)."

### Delete modal

Confirmation text: "Delete `<name>`? This will permanently destroy the workspace, including all data in the 20Gi volume."

### Navigation

Add "Workspaces" link to the site header/sidebar nav alongside existing links (Environments, Templates, Dashboard).

---

## Section 4: CLI (`apps/cli/cmd/workspace.go`)

New file following `app.go` patterns (tablewriter, `client.Query`/`client.Mutation`).

### Commands

```
devhub workspace list
devhub workspace create <name> [--repo <url>]... [--ssh-key <path>]
devhub workspace delete <name>
devhub workspace forward <name> [--local-port <port>]
```

**`list`** — table columns: Name, Repos, Phase, Ready, Created.

**`create`**:
- `--repo` is a repeatable string flag (collects multiple repo URLs)
- `--ssh-key` takes a file path; CLI reads the file contents and sends as `sshKey` string in the create mutation

**`delete`** — calls `workspace.delete`, prints `Deleted "<name>"`.

**`forward`**:
- Calls `workspace.getForwardInfo` to get `namespace`, `podName`, `port`
- Constructs WebSocket URL: `wss://<server>/portforward/<namespace>/<podName>?port=8443`
- Calls `forward.StartTunnel` (same as `devhub app forward`)
- `--local-port` defaults to `8080`

Registered in `root.go`:
```go
rootCmd.AddCommand(workspaceCmd)
```

---

## What is NOT in Slice 4

- Gateway API / Ingress for browser access (future slice)
- Workspace status page or logs viewer
- SSH key management UI (add/rotate/delete keys independently of workspace creation)
- Multi-user SSH key sharing per environment
