# operator

Kubernetes operator that reconciles the devhub platform's CRDs. Built with [controller-runtime](https://github.com/kubernetes-sigs/controller-runtime) (Kubebuilder layout). Part of the [devhub monorepo](../../README.md); ships as a subchart under `packages/charts/devhub/charts/operator`.

## What it manages

API group: `devhub.srkn.me/v1alpha1`. Four CRDs, two controllers per resource scope:

| CRD | Scope | What the reconciler does |
|---|---|---|
| `DeveloperEnvironment` | cluster | Provisions a per-tenant Namespace with a `NetworkPolicy` (egress-only) and a `ResourceQuota`. No ServiceAccount/RBAC in the tenant namespace — all writes go through the platform API. |
| `AppTemplate` | cluster | Validates one of four source types (`builtin`, `fields`, `helm`, `manifest`) and surfaces a `Ready` condition with a typed reason. Reconciliation is intentionally validation-only; deployment lives in `AppInstance`. Built-in templates are seeded at startup by a leader-gated runnable (`cmd/seed.go`). |
| `AppInstance` | namespaced | Materialises an `AppTemplate` into the tenant namespace: dispatches per source type to `appinstance_{builtin,fields,helm,manifest}.go`, owns the resulting Deployment / Service / PVC / Secret, optionally attaches an `HTTPRoute` to an admin-provided Gateway when `spec.expose` is set. |
| `Workspace` | namespaced | A vscode-server pod with attached git repos and an SSH key. Owns Deployment / Service / PVC / Secret + an auto-exposed `HTTPRoute`. |

Routing is BYO: the operator creates `HTTPRoute` resources that attach cross-namespace via `parentRefs` to one or more admin-managed Gateways. See `internal/routing/` and the chart README at `../../packages/charts/devhub/README.md` for the full model.

## Layout

```
apps/operator/
├── api/v1alpha1/                 — CRD type definitions + CEL XValidation
├── cmd/
│   ├── main.go                   — manager wiring, controller registration
│   ├── options.go                — flag parsing, routing config load
│   └── seed.go                   — leader-gated builtin-template seeder
├── internal/
│   ├── condition/                — status-condition helpers + tests
│   ├── controller/               — the 4 reconcilers + per-source dispatchers
│   ├── patcher/                  — DeferStatus helper (avoids multi-update races)
│   ├── routing/                  — hostname template + HTTPRoute builder
│   ├── seed/                     — builtin AppTemplate definitions
│   └── templates/                — preset builders (postgres, redis, …) + manifest allow-list
├── config/                       — kustomize bases (CRDs, RBAC, manager, samples)
└── test/e2e/                     — kubebuilder e2e scaffold
```

## Build, test, run

All commands run from `apps/operator/`. The Makefile pins tool versions via `bin/`.

```sh
make build           # compile the manager binary
make test            # unit + envtest (downloads kubebuilder envtest binaries on first run)
make lint            # golangci-lint
make manifests       # regenerate CRD YAML from *_types.go (run after editing API types)
make generate        # regenerate DeepCopy implementations
make install         # apply CRDs to the cluster in ~/.kube/config
make run             # run the manager from your host (uses ~/.kube/config)
```

End-to-end tests spin up a dedicated kind cluster:

```sh
make test-e2e        # creates kind cluster `operator-test-e2e`, runs ginkgo specs, tears down
```

## Live development against a cluster (DevSpace)

For iterative work against an existing cluster, run from the **monorepo root** (not from this directory):

```sh
devspace dev                  # swap operator pod for golang:1.25 + air hot-reload
```

The `operator` dev profile in `devspace.yaml` mirrors source into the pod and runs [`air`](https://github.com/air-verse/air), which rebuilds and restarts the manager on every `.go` save.

If you change a CRD type, regenerate manifests and re-apply them:

```sh
cd apps/operator && make generate manifests install
```

`air` then picks up the Go changes automatically.

> The repo also ships a `devspace.yaml` `up` command that wraps the above with a Flux-suspend step for the author's specific GitOps setup. New contributors should use `devspace dev` directly.

## Distribution

The operator is packaged as a Helm subchart at `../../packages/charts/devhub/charts/operator/` and is installed via the umbrella chart `devhub`. CRDs are kept in sync between `config/crd/bases/` and the chart's `crds/` directory; CI fails if they drift (see `.github/workflows/docker-build.yaml`).

The kubebuilder Makefile also retains `make build-installer` (produces `dist/install.yaml` via kustomize) and the OLM bundle targets (`make bundle`), but neither is the supported distribution path — they're kept for local debugging only.

## License

Apache License 2.0. See [LICENSE](../../LICENSE) at the repo root.
