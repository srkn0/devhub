// Package patcher implements the deferred status-patch pattern used by every
// reconciler. The canonical flow is:
//
//	orig := obj.DeepCopy()
//	defer patcher.DeferStatus(ctx, r.Client, obj, orig)()
//	// ... mutate obj.Status freely ...
//	return ctrl.Result{}, someErr
//
// On return, the deferred fn diffs orig vs obj and emits a single
// Status().Patch with the JSON merge patch. This:
//
//  1. Replaces the ad-hoc "Status().Update at every return point" pattern,
//     which was generating multiple round-trips per reconcile and racing on
//     resourceVersion.
//  2. Uses the /status subresource via MergeFrom — no conflict with concurrent
//     spec writes (the two subresources are independently versioned).
//  3. No-ops cleanly when nothing changed, so reconciles on stable state
//     don't churn etcd.
package patcher

import (
	"context"

	"k8s.io/apimachinery/pkg/api/equality"
	"sigs.k8s.io/controller-runtime/pkg/client"
	logf "sigs.k8s.io/controller-runtime/pkg/log"
)

// DeferStatus returns a function suitable for `defer`. It captures `orig` by
// reference; the deferred fn diffs orig vs obj (mutated in-place by the caller)
// and emits a Status().Patch only when the two differ semantically.
//
// Errors are logged but not surfaced — the deferred fn cannot influence the
// outer return value without ugly named-return acrobatics. Status patching is
// best-effort; if it fails, the next reconcile will retry from a fresh Get.
func DeferStatus(ctx context.Context, c client.Client, obj, orig client.Object) func() {
	return func() {
		if equality.Semantic.DeepEqual(orig, obj) {
			return
		}
		log := logf.FromContext(ctx)
		if err := c.Status().Patch(ctx, obj, client.MergeFrom(orig)); err != nil {
			log.Error(err, "deferred status patch failed", "name", obj.GetName(), "namespace", obj.GetNamespace())
		}
	}
}
