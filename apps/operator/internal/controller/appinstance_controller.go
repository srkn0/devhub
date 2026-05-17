package controller

import (
	"context"
	"fmt"
	"strings"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/builder"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	logf "sigs.k8s.io/controller-runtime/pkg/log"
	"sigs.k8s.io/controller-runtime/pkg/predicate"
	gatewayv1 "sigs.k8s.io/gateway-api/apis/v1"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	"github.com/srkn0/devhub-operator/internal/condition"
	"github.com/srkn0/devhub-operator/internal/patcher"
	"github.com/srkn0/devhub-operator/internal/routing"
	"github.com/srkn0/devhub-operator/internal/templates"
)

const (
	appInstanceFinalizer = "appinstance.devhub.srkn.me/finalizer"

	// helmOpTimeout bounds Helm install/upgrade/uninstall/status calls. A slow
	// chart repo would otherwise hang the entire reconcile worker for whatever
	// the manager's global budget is.
	helmOpTimeout = 30 * time.Second
)

type AppInstanceReconciler struct {
	client.Client
	Scheme     *runtime.Scheme
	Recorder   record.EventRecorder
	RestConfig *rest.Config
	Routing    *routing.Config
}

// +kubebuilder:rbac:groups=devhub.srkn.me,resources=appinstances,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=appinstances/status,verbs=get;update;patch
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=appinstances/finalizers,verbs=update
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=apptemplates,verbs=get;list;watch
// +kubebuilder:rbac:groups=apps,resources=deployments,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=services,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=persistentvolumeclaims,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=secrets,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=events,verbs=create;patch
// +kubebuilder:rbac:groups=gateway.networking.k8s.io,resources=httproutes,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=gateway.networking.k8s.io,resources=httproutes/status,verbs=get

func (r *AppInstanceReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	log := logf.FromContext(ctx)

	instance := &devhubv1alpha1.AppInstance{}
	if err := r.Get(ctx, req.NamespacedName, instance); err != nil {
		return ctrl.Result{}, client.IgnoreNotFound(err)
	}

	// Fetch the template up front — deletion needs it (to decide whether to
	// run HelmUninstall). Template being gone is a recoverable state.
	tmpl := &devhubv1alpha1.AppTemplate{}
	templateMissing := false
	if err := r.Get(ctx, types.NamespacedName{Name: instance.Spec.TemplateRef}, tmpl); err != nil {
		if apierrors.IsNotFound(err) {
			templateMissing = true
		} else {
			return ctrl.Result{}, err
		}
	}

	if !instance.DeletionTimestamp.IsZero() {
		return r.finalize(ctx, instance, tmpl, templateMissing)
	}

	// See workspace_controller.go for why this doesn't return early — short
	// version: GenerationChangedPredicate filters the watch event triggered
	// by a finalizer-only Update.
	if controllerutil.AddFinalizer(instance, appInstanceFinalizer) {
		if err := r.Update(ctx, instance); err != nil {
			return ctrl.Result{}, err
		}
	}

	// Deferred status patch — every condition/phase mutation below lands as
	// a single Status().Patch when the function returns.
	orig := instance.DeepCopy()
	defer patcher.DeferStatus(ctx, r.Client, instance, orig)()

	wasReady := instance.Status.Ready

	if instance.Status.Phase == "" {
		instance.Status.Phase = "Provisioning"
		condition.Set(&instance.Status.Conditions, instance.Generation, devhubv1alpha1.ConditionReady,
			metav1.ConditionUnknown, devhubv1alpha1.ReasonReconciling, "Starting reconciliation")
	}

	if templateMissing {
		log.Info("AppTemplate not found", "template", instance.Spec.TemplateRef)
		condition.Set(&instance.Status.Conditions, instance.Generation, devhubv1alpha1.ConditionTemplateValid,
			metav1.ConditionFalse, devhubv1alpha1.ReasonTemplateNotFound,
			fmt.Sprintf("AppTemplate %q not found", instance.Spec.TemplateRef))
		instance.Status.Phase = "Failed"
		return ctrl.Result{}, nil
	}
	condition.Set(&instance.Status.Conditions, instance.Generation, devhubv1alpha1.ConditionTemplateValid,
		metav1.ConditionTrue, devhubv1alpha1.ReasonProvisioned, "AppTemplate found and source resolved")

	if err := r.dispatchSource(ctx, instance, tmpl); err != nil {
		return ctrl.Result{}, err
	}

	expose := effectiveExpose(tmpl)
	if err := r.reconcileHTTPRoute(ctx, instance, tmpl, expose); err != nil {
		// Route failure shouldn't mask deployment readiness — the condition is
		// already set inside reconcileHTTPRoute. Return the error so the manager
		// retries with backoff.
		return ctrl.Result{}, err
	}

	if !wasReady && instance.Status.Ready && r.Recorder != nil {
		r.Recorder.Event(instance, corev1.EventTypeNormal, "Ready",
			fmt.Sprintf("AppInstance %s is ready", instance.Name))
	}

	instance.Status.ObservedGeneration = instance.Generation
	return ctrl.Result{}, nil
}

// dispatchSource routes to the source-type handler. CEL admission validation
// guarantees exactly one source is set, so the default branch is defensive
// only.
func (r *AppInstanceReconciler) dispatchSource(ctx context.Context, instance *devhubv1alpha1.AppInstance, tmpl *devhubv1alpha1.AppTemplate) error {
	switch {
	case tmpl.Spec.Source.Builtin != nil:
		return r.reconcileBuiltin(ctx, instance, tmpl)
	case tmpl.Spec.Source.Fields != nil:
		return r.reconcileFields(ctx, instance, tmpl)
	case tmpl.Spec.Source.Helm != nil:
		return r.reconcileHelm(ctx, instance, tmpl)
	case tmpl.Spec.Source.Manifest != nil:
		return r.reconcileManifest(ctx, instance, tmpl)
	default:
		condition.Set(&instance.Status.Conditions, instance.Generation, devhubv1alpha1.ConditionReady,
			metav1.ConditionFalse, devhubv1alpha1.ReasonNoSource, "AppTemplate has no source type configured")
		instance.Status.Phase = "Failed"
		return nil
	}
}

// finalize runs cleanup on deletion. The only operator-specific cleanup is the
// Helm uninstall path; everything else is GC'd via OwnerReferences.
//
// Helm uninstall errors are classified:
//   - "release not found" is benign (idempotent): we proceed with finalizer
//     removal.
//   - Other errors block finalizer removal so the manager retries; otherwise
//     we'd leak the chart's resources in the cluster.
func (r *AppInstanceReconciler) finalize(ctx context.Context, instance *devhubv1alpha1.AppInstance, tmpl *devhubv1alpha1.AppTemplate, templateMissing bool) (ctrl.Result, error) {
	log := logf.FromContext(ctx)
	if !controllerutil.ContainsFinalizer(instance, appInstanceFinalizer) {
		return ctrl.Result{}, nil
	}

	// If the template is gone, the source type is unknown — attempt uninstall
	// defensively. It's a no-op when no Helm release exists.
	shouldUninstall := templateMissing || (tmpl != nil && tmpl.Spec.Source.Helm != nil)
	if shouldUninstall {
		uctx, cancel := context.WithTimeout(ctx, helmOpTimeout)
		defer cancel()
		if err := templates.HelmUninstall(uctx, r.RestConfig, instance.Namespace, instance.Name); err != nil {
			if !isHelmReleaseNotFound(err) {
				log.Error(err, "Helm uninstall failed; will retry", "name", instance.Name)
				return ctrl.Result{}, fmt.Errorf("helm uninstall: %w", err)
			}
			log.Info("Helm uninstall: no release found (benign)", "name", instance.Name)
		}
	}

	controllerutil.RemoveFinalizer(instance, appInstanceFinalizer)
	if r.Recorder != nil {
		r.Recorder.Event(instance, corev1.EventTypeNormal, "Deleted",
			fmt.Sprintf("AppInstance %s finalized", instance.Name))
	}
	return ctrl.Result{}, r.Update(ctx, instance)
}

// isHelmReleaseNotFound matches the helm SDK's release-not-found sentinel
// without dragging the SDK error type up here. String match is brittle but
// the SDK does not expose a stable typed error for this case.
func isHelmReleaseNotFound(err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	return strings.Contains(msg, "release: not found") || strings.Contains(msg, "release not found")
}

func (r *AppInstanceReconciler) SetupWithManager(mgr ctrl.Manager) error {
	b := ctrl.NewControllerManagedBy(mgr).
		Named("appinstance").
		For(&devhubv1alpha1.AppInstance{}, builder.WithPredicates(predicate.GenerationChangedPredicate{})).
		Owns(&appsv1.Deployment{}).
		Owns(&corev1.Service{}).
		Owns(&corev1.PersistentVolumeClaim{}).
		Owns(&corev1.Secret{})
	if r.Routing != nil {
		b = b.Owns(&gatewayv1.HTTPRoute{})
	}
	return b.Complete(r)
}

// envOverridesToCore is shared by reconcileBuiltin / reconcileFields.
func envOverridesToCore(in []devhubv1alpha1.EnvVarSpec) []corev1.EnvVar {
	if len(in) == 0 {
		return nil
	}
	out := make([]corev1.EnvVar, 0, len(in))
	for _, e := range in {
		out = append(out, corev1.EnvVar{Name: e.Name, Value: e.Value})
	}
	return out
}

// compile-time assertion: unstructured.Unstructured implements client.Object.
var _ client.Object = (*unstructured.Unstructured)(nil)
