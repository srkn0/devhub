---
title: Operator (apps/operator)
description: Tour of the Go controller code — CRDs, reconcilers, helpers.
sidebar:
  order: 2
---

Standard Kubebuilder layout with a couple of extras. The fastest read-order:

1. cmd/main.go — manager wiring.
2. One full reconciler, e.g. internal/controller/workspace_controller.go.
3. The two helper packages: internal/patcher/ and internal/condition/.

That covers the model.

## Directory tour

```
apps/operator/
├── api/v1alpha1/              CRD types + DeepCopy + kubebuilder markers
├── cmd/
│   ├── main.go                manager wiring, scheme registration, signal handling
│   ├── options.go             flag parsing (testable — takes a *flag.FlagSet)
│   ├── controllers.go         the four registerControllers calls in one place
│   └── seed.go                leader-gated AppTemplate seeder runnable
├── internal/
│   ├── condition/             status-condition helpers + tests
│   ├── patcher/               DeferStatus — the once-on-exit status patcher
│   ├── routing/               BuildHTTPRoute + hostname template (parsed once)
│   ├── seed/                  builtin AppTemplate specs
│   ├── templates/             per-preset Deployment/Service builders + hardening
│   └── controller/            the four reconcilers + per-source dispatchers
├── config/                    kustomize bases (CRDs, RBAC, manager, samples)
└── test/e2e/                  ginkgo e2e scaffold (build-tag-gated)
```

## The four reconcilers

| Reconciler | File | What it owns |
|---|---|---|
| Environment | environment_controller.go + environment_resources.go | Namespace, NetworkPolicy, ResourceQuota, LimitRange |
| AppTemplate | apptemplate_controller.go | Nothing (validation-only) — but populates `status.instanceCount` via a field index |
| AppInstance | appinstance_controller.go + per-source files | Deployment, Service, PVC, Secret, HTTPRoute (conditionally) |
| Workspace | workspace_controller.go + workspace_resources.go + workspace_route.go | Deployment, Service, PVC, HTTPRoute |

Each follows the pattern in [reconciliation model](/architecture/reconciliation-model/): deferred status patch, `condition.Set` with ObservedGeneration, finalizer where needed.

## The per-source dispatch (AppInstance)

`dispatchSource()` in appinstance_controller.go:

```go
switch {
case tmpl.Spec.Source.Builtin != nil:
    return r.reconcileBuiltin(ctx, instance, tmpl)
case tmpl.Spec.Source.Custom != nil:
    return r.reconcileCustom(ctx, instance, tmpl)
case tmpl.Spec.Source.Helm != nil:
    return r.reconcileHelm(ctx, instance, tmpl)
case tmpl.Spec.Source.Manifest != nil:
    return r.reconcileManifest(ctx, instance, tmpl)
}
```

CEL admission enforces that exactly one source is set, so the default branch is defensive only.

All four handlers return `(ctrl.Result, error)`. Three of them — builtin, custom, manifest — return `ctrl.Result{}` and let `Owns(&Deployment{})` requeue them via watches. Helm is different: it returns `ctrl.Result{RequeueAfter: 15 * time.Second}` while the release isn't yet `deployed`, because the chart's resources don't carry OwnerReferences and the Owns watch can't fire for them.

## internal/templates: where the Kubernetes shapes live

### builtin.go

Eight built-in presets, defined as `BuildResources(preset, ns, name, opts)` returning a `[]client.Object`. One builder function per preset (`buildPostgres`, `buildMysql`, …).

Adding a new preset:

1. Add a `PresetMeta` entry to the `Presets` map.
2. Add a `build<Preset>` function returning `[]client.Object`.
3. Optionally extend `BuildCredentials` if the preset needs a credentials Secret.
4. Add an entry to internal/seed/builtin_templates.go so the operator seeds it.
5. Keep the API in sync — `BUILTIN_PRESETS_WITH_WEB_UI` in packages/api/src/routers/app-templates.ts mirrors the `ExposeHttpPort` field.

### defaults.go

Three resource profiles (`smallResources`, `mediumResources`, `largeResources`), plus `ApplyPresetHardening` and `ApplyBaselineHardening`.

Hardening sets `runAsNonRoot=true` only on baseline pods. The upstream postgres / mysql / mongo images start as root and `gosu` down inside the entrypoint, so forcing non-root breaks them.

### manifest.go

Parses raw user YAML and rejects forbidden kinds — `Node`, `ClusterRole`, `ClusterRoleBinding`, anything cluster-scoped. The allow-list is explicit and the comments explain the reasoning per kind.

### helm.go

Wraps the Helm v3 SDK. Two things worth knowing:

- Every helm call is bounded by a context with `helmOpTimeout` (30 seconds), so a slow chart repo can't hang the reconcile worker.
- `IsReleaseNotFound(err)` uses `errors.Is(err, driver.ErrReleaseNotFound)`, not string-matching the error message. The previous string-match version was fragile across Helm SDK versions.

## internal/patcher and internal/condition

Small but load-bearing.

`patcher.DeferStatus` does the once-on-exit status patch — see [reconciliation model](/architecture/reconciliation-model/) for why.

`condition.Set` writes a `metav1.Condition` only if the status flipped, and always stamps `observedGeneration`.

Both have unit tests in their package. Together they're the main reason the hand-written-reconciler bug classes (multi-update races, stale ObservedGeneration, status-vs-spec patch conflicts) don't appear in this codebase.

## internal/routing

Three small files.

- config.go defines `Config`, `Load` (reads the routing YAML from disk), and `Validate`.
- template.go evaluates the hostname template. Parsed once at `Load()` time and stored on `Config.hostnameTmpl`, not re-parsed per call.
- route.go builds the `HTTPRoute` object that gets applied.

## cmd/seed.go

The built-in AppTemplate seeder, wired as a `manager.Runnable` that runs once on startup. Gated by leader election (`NeedLeaderElection: true`) so two operator replicas don't race to `Create()` the same CR.

Failures retry with exponential backoff up to about 3 minutes. Persistent failures surface via the manager's `Add()` error path rather than log-and-continue.

## test/

- internal/controller/*_test.go — envtest-based controller tests, Ginkgo + Gomega.
- internal/condition/*_test.go + internal/patcher/*_test.go — pure Go unit tests.
- cmd/options_test.go — flag-parsing tests.
- test/e2e/ — kubebuilder-generated scaffold. Gated behind `//go:build e2e` so `go test ./...` can't accidentally run its `kubectl apply -f cert-manager.yaml` lifecycle hooks against a real cluster.

Run them with `cd apps/operator && make test`. The Makefile downloads kubebuilder envtest binaries on first run and caches them under `bin/k8s/`.
