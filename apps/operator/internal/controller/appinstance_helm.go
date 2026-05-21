package controller

import (
	"context"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	logf "sigs.k8s.io/controller-runtime/pkg/log"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	cond "github.com/srkn0/devhub-operator/internal/condition"
	"github.com/srkn0/devhub-operator/internal/templates"
)

// helmPendingRequeue is how often we re-check a Helm release that hasn't
// reached "deployed" status yet. We can't Owns(...)-watch the chart's
// resources (the helm SDK manages them with its own bookkeeping rather than
// our AppInstance OwnerReferences), so requeue is the only way to converge.
const helmPendingRequeue = 15 * time.Second

// helmHashAnnotation stores the HelmSourceHash of the chart/repo/version/values
// last applied by HelmInstallOrUpgrade. reconcileHelm skips the
// revision-bumping `helm upgrade` whenever the desired hash already matches it.
const helmHashAnnotation = "devhub.srkn.me/helm-applied-hash"

// reconcileHelm handles AppInstances backed by a Helm chart reference. The
// chart's resources are not owned by the AppInstance via OwnerReferences (the
// helm SDK manages its own bookkeeping via the release-named Secret); cleanup
// happens via HelmUninstall on the finalizer path.
//
// Each helm SDK call is bounded by helmOpTimeout via context — a slow or
// unreachable chart repo can't hang the reconcile worker indefinitely.
func (r *AppInstanceReconciler) reconcileHelm(ctx context.Context, instance *devhubv1alpha1.AppInstance, tmpl *devhubv1alpha1.AppTemplate) (ctrl.Result, error) {
	log := logf.FromContext(ctx)
	helmSrc := tmpl.Spec.Source.Helm
	log.Info("Provisioning from Helm source", "name", instance.Name, "chart", helmSrc.Chart)

	desiredHash := templates.HelmSourceHash(helmSrc)

	// Skip-when-up-to-date guard. `helm upgrade` bumps the release revision
	// every time it runs, and reconcileHelm fires on every requeue (the 15s
	// readiness poll) and every AppTemplate edit. Without this gate that piles
	// up sh.helm.release Secrets. Only install/upgrade when the chart inputs
	// actually changed since our last successful apply.
	if instance.Annotations[helmHashAnnotation] != desiredHash {
		installCtx, cancel := context.WithTimeout(ctx, helmOpTimeout)
		err := templates.HelmInstallOrUpgrade(installCtx, r.RestConfig, instance.Namespace, instance.Name, helmSrc)
		cancel()
		if err != nil {
			log.Error(err, "Helm install/upgrade failed", "name", instance.Name)
			cond.Set(&instance.Status.Conditions, instance.Generation, devhubv1alpha1.ConditionReady,
				metav1.ConditionFalse, devhubv1alpha1.ReasonHelmFailed, err.Error())
			instance.Status.Phase = "Failed"
			// Return the error so the manager retries with its standard backoff.
			// Previously this swallowed the error, leaving a transient chart-repo
			// hiccup as a permanent Failed state until the spec was touched.
			return ctrl.Result{}, err
		}
		if err := r.setHelmAppliedHash(ctx, instance, desiredHash); err != nil {
			return ctrl.Result{}, err
		}
	}

	statusCtx, cancelStatus := context.WithTimeout(ctx, helmOpTimeout)
	defer cancelStatus()
	ready, err := templates.HelmReleaseReady(statusCtx, r.RestConfig, instance.Namespace, instance.Name)
	if err != nil {
		log.Error(err, "Helm status check failed", "name", instance.Name)
		// The release was removed out-of-band — drop the stored hash so the
		// next reconcile reinstalls instead of trusting a stale annotation.
		// This is a recoverable state, so continue the reconcile.
		if templates.IsReleaseNotFound(err) {
			if clearErr := r.setHelmAppliedHash(ctx, instance, ""); clearErr != nil {
				return ctrl.Result{}, clearErr
			}
		} else {
			// Any other status-check failure (e.g. a transient apiserver or
			// Helm-storage error) is not recoverable within this reconcile.
			// Surface it so the manager retries with backoff — mirrors the
			// install path above. Previously this was logged and swallowed,
			// so the manager never backed off and the instance silently kept
			// whatever stale readiness it last had.
			cond.Set(&instance.Status.Conditions, instance.Generation, devhubv1alpha1.ConditionReady,
				metav1.ConditionFalse, devhubv1alpha1.ReasonHelmFailed, err.Error())
			instance.Status.Phase = "Failed"
			return ctrl.Result{}, err
		}
	}

	instance.Status.Ready = ready
	if ready {
		instance.Status.Phase = "Ready"
		cond.Set(&instance.Status.Conditions, instance.Generation, devhubv1alpha1.ConditionReady,
			metav1.ConditionTrue, devhubv1alpha1.ReasonHelmDeployed, "Helm release is deployed")
		return ctrl.Result{}, nil
	}

	instance.Status.Phase = "Provisioning"
	cond.Set(&instance.Status.Conditions, instance.Generation, devhubv1alpha1.ConditionReady,
		metav1.ConditionFalse, "HelmReleasePending", "Helm release not yet in deployed status")
	// Re-check periodically until ready. There's no Owns watch on Helm
	// chart resources to wake us up otherwise.
	return ctrl.Result{RequeueAfter: helmPendingRequeue}, nil
}

// setHelmAppliedHash patches the helm-applied-hash annotation on the
// AppInstance. It patches a throwaway stub rather than the shared `instance`
// so the in-flight Status mutations (flushed by the deferred status patch)
// are left intact — a client.Patch on `instance` would overwrite its Status
// with the server's copy. Annotation-only changes don't bump
// metadata.generation, so the GenerationChangedPredicate on the controller's
// For() filters the resulting watch event — this cannot cause a reconcile
// loop. Pass an empty hash to clear the annotation.
func (r *AppInstanceReconciler) setHelmAppliedHash(ctx context.Context, instance *devhubv1alpha1.AppInstance, hash string) error {
	if instance.Annotations[helmHashAnnotation] == hash {
		return nil
	}
	// hash is a hex sha256 digest and helmHashAnnotation is a constant, so the
	// hand-built merge patch needs no escaping.
	var body string
	if hash == "" {
		body = `{"metadata":{"annotations":{"` + helmHashAnnotation + `":null}}}`
	} else {
		body = `{"metadata":{"annotations":{"` + helmHashAnnotation + `":"` + hash + `"}}}`
	}
	stub := &devhubv1alpha1.AppInstance{}
	stub.Name = instance.Name
	stub.Namespace = instance.Namespace
	if err := r.Patch(ctx, stub, client.RawPatch(types.MergePatchType, []byte(body))); err != nil {
		return err
	}
	// Reflect the change in memory so a later read in this reconcile is correct.
	if instance.Annotations == nil {
		instance.Annotations = map[string]string{}
	}
	if hash == "" {
		delete(instance.Annotations, helmHashAnnotation)
	} else {
		instance.Annotations[helmHashAnnotation] = hash
	}
	return nil
}
