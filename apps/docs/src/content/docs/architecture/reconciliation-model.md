---
title: Reconciliation model
description: How the controllers actually work — requeue strategy, status conditions, owner refs, where finalizers are and aren't used and why.
sidebar:
  order: 5
---

The four reconcilers all follow the same pattern, with two helpers in `internal/` that absorb the painful parts of writing a reconciler by hand. Reading one (`workspace_controller.go` is a good start) and the two helpers gets you the model.

## One reconcile pass

```mermaid
flowchart TD
    start([Reconcile fires])
    get["Get CR by name"]
    notfound{NotFound?}
    deleted{deletionTimestamp set?}
    addfin["AddFinalizer + Update"]
    deepcopy["orig := cr.DeepCopy()"]
    deferpatch["defer DeferStatus(ctx, cr, orig)"]
    dispatch["dispatch by source type<br/>(AppInstance) /<br/>do work (Env, Workspace)"]
    builds["templates.Build*()<br/>returns []client.Object"]
    apply["applyObjects()<br/>CreateOrUpdate each<br/>with OwnerReference"]
    readyfn["readyFn() probe"]
    setcond["set conditions[Ready] / phase<br/>on the in-memory CR"]
    ret([return ctrl.Result{}, nil])
    fin["finalize: HelmUninstall etc."]
    rmfin["RemoveFinalizer + Update"]
    requeue([return — manager backoff handles retry])

    start --> get
    get --> notfound
    notfound -->|yes| ret
    notfound -->|no| deleted
    deleted -->|yes| fin
    fin --> rmfin
    rmfin --> ret
    deleted -->|no| addfin
    addfin --> deepcopy
    deepcopy --> deferpatch
    deferpatch --> dispatch
    dispatch --> builds
    builds --> apply
    apply --> readyfn
    readyfn --> setcond
    setcond -->|on function return| deferpatch_eval["DeferStatus<br/>diffs orig vs cr<br/>issues one Status().Patch()<br/>if anything changed"]
    deferpatch_eval --> ret
    apply -.->|error| requeue
```

The dashed edge is the error path: any returned error short-circuits to the manager's backoff queue, but the deferred status patch still runs (capturing the error in `conditions`). That's how the UI sees `phase: Failed` even on a controller crash mid-reconcile — the `defer` is the load-bearing piece.

## The deferred status patch

Every reconciler captures a `DeepCopy()` of the CR at entry and then `defer`s a single status patch:

```go
orig := env.DeepCopy()
defer patcher.DeferStatus(ctx, r.Client, env, orig)()
```

Source: `internal/patcher/`. The helper diffs the original against the in-memory CR when the function returns and issues exactly one `Status().Patch()` if anything changed. This kills three classes of bug:

1. **Multiple Status writes per reconcile** racing each other and producing flapping status.
2. **Forgotten status update** when an early `return` skips the explicit `r.Status().Update(...)` at the bottom.
3. **resourceVersion conflicts** from interleaving status writes with spec writes — the patch only touches `/status`.

A reconciler body therefore mutates the in-memory CR freely (set conditions, change phase, populate `status.URL`); the patch lands exactly once at the end.

## Conditions with always-stamped ObservedGeneration

Status conditions go through `internal/condition`:

```go
condition.Set(&inst.Status.Conditions, inst.Generation,
    devhubv1alpha1.ConditionReady,
    metav1.ConditionTrue, "DeploymentReady", "Deployment is ready")
```

`condition.Set` stamps `lastTransitionTime` only when the status flips, but always sets `observedGeneration` to the value passed in. That last bit matters: it's how UIs know whether the controller has *seen* the latest spec yet ("`metadata.generation == status.observedGeneration` → up to date"). Hand-rolled conditions almost always forget to stamp ObservedGeneration.

## Finalizers: when and why

| CR | Finalizer? | Why |
|---|---|---|
| `Environment` | Yes | Emits a `Deleted` event for the audit trail; the actual cleanup is OwnerReferences cascade-GC'ing the namespace and everything in it. |
| `AppInstance` | Yes | Helm-source instances need `HelmUninstall` to delete the chart's resources — the Helm SDK manages those separately from K8s OwnerReferences. Other source types don't strictly need a finalizer but share one for symmetry. |
| `Workspace` | Yes | Same as Environment — event emission. Resources are GC'd via OwnerReferences. |
| `AppTemplate` | No | Pure validation logic. Nothing external to clean up. |

The plumbing is the same shape in all three: add the finalizer before doing any real work, run cleanup in `finalize()` on the deletion path, remove the finalizer when cleanup succeeds.

One nuance: AppInstance's reconciler adds the finalizer **before** the template Get. If the template read returns a transient error, the reconciler returns and retries — but the finalizer is already there, so if the user deletes the CR in that window, `finalize()` still gets a chance to run Helm uninstall on the next reconcile. The earlier ordering (template Get before finalizer add) had a window where a delete during the transient error would skip cleanup. See the comment on `apps/operator/internal/controller/appinstance_controller.go`'s `Reconcile`.

## Watches and Owns

`SetupWithManager` wires up the watch surface:

```go
return ctrl.NewControllerManagedBy(mgr).
    Named("appinstance").
    For(&devhubv1alpha1.AppInstance{}, builder.WithPredicates(predicate.GenerationChangedPredicate{})).
    Owns(&appsv1.Deployment{}).
    Owns(&corev1.Service{}).
    Owns(&corev1.PersistentVolumeClaim{}).
    Owns(&corev1.Secret{}).
    Watches(&devhubv1alpha1.AppTemplate{}, handler.EnqueueRequestsFromMapFunc(...)).
    Complete(r)
```

`For` is the primary CRD; `GenerationChangedPredicate` filters out events where only metadata changed (annotations, labels, finalizer-only updates), saving a reconcile per. `Owns` wires watches on subresources so a change to the Deployment (replica becoming ready, image bump) triggers a reconcile of the AppInstance — that's how `status.ready` flips without polling.

`Watches(&AppTemplate{})` with a `MapFunc` is the "fan out template edit to instances" pattern: when an AppTemplate is edited, the map function lists every AppInstance with that `spec.templateRef` (using a registered field index — see `appInstanceTemplateRefIndex`) and enqueues each.

## Helm: the requeue exception

Helm-source AppInstances are an exception to the Owns-watch model. The Helm SDK manages its own bookkeeping (release Secret named `sh.helm.release.v1.<name>.v1`), and the chart's resources don't carry `ownerReferences` pointing back to our AppInstance. So `Owns(&Deployment{})` doesn't fire when the chart's Deployment becomes ready.

Workaround: when `HelmReleaseReady()` returns `false`, the Helm reconciler returns `ctrl.Result{RequeueAfter: 15 * time.Second}` (see `helmPendingRequeue` in `appinstance_helm.go`). The 15s loop ends when the release transitions to `deployed`. Without the requeue, a pending install would stick in `Provisioning` forever until the user touched the spec.

The other source types (`builtin`, `custom`, `manifest`) don't need this — they own their resources via OwnerReferences and the Owns watch fires correctly.

## Apply: why we don't do `t.Spec = d.Spec`

`internal/controller/appinstance_apply.go`'s `copyDesiredInto` looks tedious — one branch per K8s kind, copying spec fields selectively. The temptation is to write `target.Spec = desired.Spec` and call it a day. That breaks badly:

The K8s API server fills in many defaults on first Create:

- `Deployment.Spec.Strategy`, `ProgressDeadlineSeconds`, `RevisionHistoryLimit`
- `PodSpec.DNSPolicy`, `RestartPolicy`, `SchedulerName`, `TerminationGracePeriodSeconds`
- Secret `Type` if not set
- Service `IPFamilies`, `IPFamilyPolicy`, `ClusterIP`

If you replace the whole spec on update, your zero values overwrite those defaults. The API server then re-defaults them in the next Update response, the `Owns` watch fires, you reconcile again, repeat — that's a write loop at >60 RPS until something else changes.

Same hazard for labels and annotations: the Deployment controller adds `deployment.kubernetes.io/revision`; replacing labels wipes it; next reconcile re-adds it; loop.

So `copyDesiredInto` is type-specific, copies only spec fields the operator owns, and merges labels/annotations additively (via `mergeStringMap`). Comments in the file spell out the reasoning for each branch.

For arbitrary user manifests (`reconcileManifest`), the same applies via `unstructured.NestedFieldNoCopy(d.Object, "spec")` — copy just the `spec` and `data` subtrees, leave server-set metadata alone.
