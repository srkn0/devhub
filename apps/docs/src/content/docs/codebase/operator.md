---
title: Operator (apps/operator)
description: Tour of the Go controller code — CRDs, reconcilers, helpers.
sidebar:
  order: 2
---

Standard Kubebuilder layout with a couple of extras. Reading `cmd/main.go` first, then one full reconciler (e.g. `internal/controller/workspace_controller.go`), then the helper packages, covers everything.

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
└── test/e2e/                  ginkgo e2e scaffold
```

## The four reconcilers

| Reconciler | File | What it owns |
|---|---|---|
| DeveloperEnvironment | `developerenvironment_controller.go` + `developerenvironment_resources.go` | Namespace, NetworkPolicy, ResourceQuota |
| AppTemplate | `apptemplate_controller.go` | Nothing (validation-only) — but populates `status.instanceCount` via a field index |
| AppInstance | `appinstance_controller.go` + per-source files | Deployment, Service, PVC, Secret, HTTPRoute (conditionally) |
| Workspace | `workspace_controller.go` + `workspace_resources.go` + `workspace_route.go` | Deployment, Service, PVC, HTTPRoute |

Each follows the pattern documented in [reconciliation model](/architecture/reconciliation-model/): `defer patcher.DeferStatus()`, condition.Set with ObservedGeneration, finalizer where needed.

## The per-source dispatch (AppInstance)

`appinstance_controller.go`'s `dispatchSource()`:

```go
switch {
case tmpl.Spec.Source.Builtin != nil:
    return r.reconcileBuiltin(ctx, instance, tmpl)
case tmpl.Spec.Source.Fields != nil:
    return r.reconcileFields(ctx, instance, tmpl)
case tmpl.Spec.Source.Helm != nil:
    return r.reconcileHelm(ctx, instance, tmpl)
case tmpl.Spec.Source.Manifest != nil:
    return r.reconcileManifest(ctx, instance, tmpl)
}
```

CEL admission (`+kubebuilder:validation:XValidation` on `AppTemplateSource`) enforces that exactly one source is set, so the default branch is defensive only.

All four handlers return `(ctrl.Result, error)`. Builtin / fields / manifest return `ctrl.Result{}` and let `Owns(&Deployment{})` requeue them via watches. Helm returns `ctrl.Result{RequeueAfter: 15*time.Second}` when the release isn't yet `deployed`, because Helm chart resources don't carry OwnerReferences and the Owns watch can't fire for them.

## internal/templates: where the K8s shapes live

`internal/templates/builtin.go` — eight built-in presets defined as `BuildResources(preset, ns, name, opts)` which returns a `[]client.Object`. One function per preset (`buildPostgres`, `buildMysql`, …). Adding a preset means:

1. Add a `PresetMeta` entry to the `Presets` map.
2. Add a `build<Preset>` function returning `[]client.Object`.
3. Optionally extend `BuildCredentials` if the preset needs a credentials Secret.
4. Add an entry to `internal/seed/builtin_templates.go` so the operator seeds it.
5. Keep the API in sync — `packages/api/src/routers/app-templates.ts`'s `BUILTIN_PRESETS_WITH_WEB_UI` mirrors the `ExposeHttpPort` field.

`defaults.go` holds three resource profiles (`smallResources`, `mediumResources`, `largeResources`) and `ApplyPresetHardening` / `ApplyBaselineHardening`. Hardening sets `runAsNonRoot=true` only on baseline pods — the upstream postgres/mysql/mongo images start as root and `gosu` down inside the entrypoint, so forcing non-root breaks them.

`manifest.go` parses raw user YAML and rejects forbidden kinds (`Node`, `ClusterRole`, `ClusterRoleBinding`, anything cluster-scoped). The allow-list is explicit and the comment explains the reasoning per kind.

`helm.go` wraps the Helm v3 SDK. Two things worth knowing: every helm call is bounded by a context with `helmOpTimeout` (30s) so a slow chart repo can't hang the reconcile worker; and `IsReleaseNotFound(err)` uses `errors.Is(err, driver.ErrReleaseNotFound)` rather than string-matching the error message (we used to do the latter — fragile across Helm versions).

## internal/patcher and internal/condition

These two are small but load-bearing. `patcher.DeferStatus` does the once-on-exit status patch — see [reconciliation model](/architecture/reconciliation-model/) for why. `condition.Set` writes a `metav1.Condition` only if the status flipped, and always stamps `observedGeneration`. Both have unit tests in their package; together they're the main reason hand-written reconciler bugs (multi-update races, stale ObservedGeneration, status-vs-spec patch conflicts) don't appear in this codebase.

## internal/routing

`config.go` defines `Config`, `Load` (reads the routing YAML from disk), and `Validate`. `template.go` evaluates the hostname template — parsed once at `Load()` and stored on `Config.hostnameTmpl`, not re-parsed per call. `route.go` builds the `HTTPRoute` object that gets applied.

## cmd/seed.go

The builtin AppTemplate seeder. Wired as a `manager.Runnable` that runs once on startup, gated by leader election (`NeedLeaderElection: true`) so two operator replicas don't race to `Create()` the same CR. Failures retry with exponential backoff up to ~3 minutes; persistent failures surface via the manager's `Add()` error path rather than being log-and-continue.

## test/

`internal/controller/*_test.go` — envtest-based controller tests with Ginkgo + Gomega. `internal/condition/*_test.go` + `internal/patcher/*_test.go` — pure Go unit tests. `cmd/options_test.go` — flag-parsing tests. `test/e2e/` — kubebuilder-generated scaffold; minimal coverage today.

To run: `cd apps/operator && make test`. The Makefile downloads kubebuilder envtest binaries on first run and caches them under `bin/k8s/`.
