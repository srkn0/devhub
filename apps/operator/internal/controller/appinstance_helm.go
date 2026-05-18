package controller

import (
	"context"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	ctrl "sigs.k8s.io/controller-runtime"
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

// reconcileHelm handles AppInstances backed by a Helm chart reference. The
// chart's resources are not owned by the AppInstance via OwnerReferences (the
// helm SDK manages its own bookkeeping via the release-named Secret); cleanup
// happens via HelmUninstall on the finalizer path.
//
// Each helm SDK call is bounded by helmOpTimeout via context — a slow or
// unreachable chart repo can't hang the reconcile worker indefinitely.
func (r *AppInstanceReconciler) reconcileHelm(ctx context.Context, instance *devhubv1alpha1.AppInstance, tmpl *devhubv1alpha1.AppTemplate) (ctrl.Result, error) {
	log := logf.FromContext(ctx)
	log.Info("Provisioning from Helm source", "name", instance.Name, "chart", tmpl.Spec.Source.Helm.Chart)

	installCtx, cancel := context.WithTimeout(ctx, helmOpTimeout)
	defer cancel()

	if err := templates.HelmInstallOrUpgrade(installCtx, r.RestConfig, instance.Namespace, instance.Name, tmpl.Spec.Source.Helm); err != nil {
		log.Error(err, "Helm install/upgrade failed", "name", instance.Name)
		cond.Set(&instance.Status.Conditions, instance.Generation, devhubv1alpha1.ConditionReady,
			metav1.ConditionFalse, devhubv1alpha1.ReasonHelmFailed, err.Error())
		instance.Status.Phase = "Failed"
		// Return the error so the manager retries with its standard backoff.
		// Previously this swallowed the error, leaving a transient chart-repo
		// hiccup as a permanent Failed state until the spec was touched.
		return ctrl.Result{}, err
	}

	statusCtx, cancelStatus := context.WithTimeout(ctx, helmOpTimeout)
	defer cancelStatus()
	ready, err := templates.HelmReleaseReady(statusCtx, r.RestConfig, instance.Namespace, instance.Name)
	if err != nil {
		log.Error(err, "Helm status check failed", "name", instance.Name)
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
