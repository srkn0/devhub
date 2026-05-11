# DevSpace Operator Setup — Design Spec

*Date: 2026-05-11*

## Context

The devhub monorepo uses DevSpace for live development against a Kubernetes cluster. The `web` and `server` services already have DevSpace entries (pod swap + file sync). The Kubebuilder operator at `apps/operator/` had no DevSpace integration and was missing RBAC objects in the cluster.

**Goal:** A single `devspace dev` command that provisions all required cluster objects (CRDs, RBAC, ServiceAccount), swaps the operator pod with a Go dev container, syncs source files, and hot-reloads via `air` on every `.go` change. A `devspace run regen-crds` command handles the CRD-type-change workflow.

---

## Architecture

```
devspace dev
  │
  ├── initCommands
  │     ├── make install              → applies CRDs via kustomize (config/crd)
  │     └── kubectl apply -k config/dev → applies RBAC + SA into devhub namespace
  │
  └── dev.operator (pod swap)
        ├── devImage: golang:1.24     → replaces distroless container
        ├── sync: apps/operator/ → /workspace
        ├── persistPaths: Go module + build cache
        └── command: air              → watches .go files, rebuilds, restarts manager
```

All cluster objects land in the `devhub` namespace (matching the existing deployment). CRDs are cluster-scoped and applied separately via `make install`.

---

## New Files

### `apps/operator/config/dev/kustomization.yaml`

Kustomize overlay for dev: applies the full `../rbac` base into `devhub` namespace with subject namespace patches. Does **not** include the manager Deployment (DevSpace manages that via pod swap).

The two patches override `subjects[0].namespace` from the generated default (`system`) to `devhub` on all ClusterRoleBindings and RoleBindings.

### `apps/operator/.air.toml`

`air` hot-reload config. Watches `.go` files in `/workspace`, debounces 1 second, runs `go build -o /tmp/manager ./cmd/main.go`, restarts with `--leader-elect --health-probe-bind-address=:8081`. Excludes `bin/`, `test/`, `vendor/`, `config/`.

---

## `devspace.yaml` Changes

### `initCommands` (new top-level key)

Run before `devspace dev` starts (idempotent):

1. `cd apps/operator && make install` — applies CRDs
2. `kubectl apply -k apps/operator/config/dev` — applies RBAC + SA

### `dev.operator` entry

| Field | Value |
|-------|-------|
| `labelSelector` | `control-plane: controller-manager` |
| `namespace` | `devhub` |
| `devImage` | `golang:1.24` |
| `workingDir` | `/workspace` |
| `sync` | `apps/operator/ → /workspace`, excludes `bin/`, `test/`, `**/*_test.go` |
| `persistPaths` | `/root/go/pkg/mod`, `/root/.cache/go-build` |

Startup command: waits for sync, installs `air`, runs `air`.

### Named commands

| Command | Action |
|---------|--------|
| `devspace run regen-crds` | `make generate manifests install` — run after editing `*_types.go` |
| `devspace run apply-manifests` | `kubectl apply -k apps/operator/config/dev` — re-apply RBAC outside dev session |

---

## Developer Workflows

| Scenario | Steps |
|----------|-------|
| Normal dev (edit controllers) | `devspace dev` → save `.go` → air rebuilds automatically |
| Add/change a CRD type | Edit `*_types.go` → `devspace run regen-crds` → air picks up deepcopy changes |
| Fresh cluster / first-time setup | `devspace dev` — initCommands handle everything |
| Re-apply RBAC outside dev | `devspace run apply-manifests` |

**What DevSpace does not manage:**
- The operator `Deployment` itself (already exists in `devhub`; DevSpace swaps its container at dev time)
- `make generate` / `make manifests` — local codegen steps using `apps/operator/bin/controller-gen`

---

## Verification

1. `devspace dev` completes — initCommands apply CRDs and RBAC without errors
2. `kubectl get sa controller-manager -n devhub` exists
3. `kubectl get clusterrole manager-role` and `kubectl get clusterrolebinding manager-rolebinding` exist
4. Operator pod is running with `golang:1.24` image
5. Edit any `.go` controller file → air recompiles and restarts manager within ~5s
6. `devspace run regen-crds` succeeds; `kubectl get crd workspaces.devhub.srkn.me` reflects any type changes
7. Operator logs show it is watching `Workspace` resources in the cluster
