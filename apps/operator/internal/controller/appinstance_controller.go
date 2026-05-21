package controller

import (
	"context"
	"fmt"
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
	"sigs.k8s.io/controller-runtime/pkg/handler"
	logf "sigs.k8s.io/controller-runtime/pkg/log"
	"sigs.k8s.io/controller-runtime/pkg/predicate"
	"sigs.k8s.io/controller-runtime/pkg/reconcile"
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

	// forceDeleteAnnotation is an operator escape hatch. A persistently
	// failing Helm uninstall would otherwise block finalizer removal forever,
	// leaving the AppInstance stuck in Terminating. Setting this annotation to
	// "true" tells finalize() to remove the finalizer despite an uninstall
	// failure (accepting a possible leaked Helm release, which is logged and
	// surfaced as a Warning event for an admin to clean up by hand).
	forceDeleteAnnotation = "devhub.srkn.me/force-delete"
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
// +kubebuilder:rbac:groups=apps,resources=deployments;daemonsets;statefulsets;replicasets,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=services,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=persistentvolumeclaims,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=secrets,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=serviceaccounts,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=configmaps,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=pods,verbs=get;list;watch
// +kubebuilder:rbac:groups=core,resources=events,verbs=create;patch
// +kubebuilder:rbac:groups=batch,resources=jobs;cronjobs,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=autoscaling,resources=horizontalpodautoscalers,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=policy,resources=poddisruptionbudgets,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=gateway.networking.k8s.io,resources=httproutes,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=gateway.networking.k8s.io,resources=httproutes/status,verbs=get

func (r *AppInstanceReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	log := logf.FromContext(ctx)

	instance := &devhubv1alpha1.AppInstance{}
	if err := r.Get(ctx, req.NamespacedName, instance); err != nil {
		return ctrl.Result{}, client.IgnoreNotFound(err)
	}

	// Deletion path — fetch the template (best-effort; it may already be gone
	// and that's a recoverable state) and run finalize. Doing this BEFORE the
	// non-deletion finalizer-add ensures a delete during a transient template
	// Get error still gets a chance to finalize on the retry.
	if !instance.DeletionTimestamp.IsZero() {
		tmpl := &devhubv1alpha1.AppTemplate{}
		templateMissing := false
		if err := r.Get(ctx, types.NamespacedName{Name: instance.Spec.TemplateRef}, tmpl); err != nil {
			if apierrors.IsNotFound(err) {
				templateMissing = true
			} else {
				return ctrl.Result{}, err
			}
		}
		return r.finalize(ctx, instance, tmpl, templateMissing)
	}

	// Add finalizer BEFORE the template Get below. A transient template-read
	// failure used to short-circuit the reconcile while the finalizer was
	// still absent — if the user then deleted the AppInstance, finalize()
	// would find no finalizer and skip Helm uninstall.
	//
	// See workspace_controller.go for why this doesn't return early — short
	// version: GenerationChangedPredicate filters the watch event triggered
	// by a finalizer-only Update.
	if controllerutil.AddFinalizer(instance, appInstanceFinalizer) {
		if err := r.Update(ctx, instance); err != nil {
			return ctrl.Result{}, err
		}
	}

	// Template fetch for the create/update path.
	tmpl := &devhubv1alpha1.AppTemplate{}
	templateMissing := false
	if err := r.Get(ctx, types.NamespacedName{Name: instance.Spec.TemplateRef}, tmpl); err != nil {
		if apierrors.IsNotFound(err) {
			templateMissing = true
		} else {
			return ctrl.Result{}, err
		}
	}

	// Deferred status patch — every condition/phase mutation below lands as
	// a single Status().Patch when the function returns.
	orig := instance.DeepCopy()
	defer patcher.DeferStatus(ctx, r.Client, instance, orig)()

	// Advance ObservedGeneration once, up front, so every reconcile path —
	// including the template-missing and dispatch-error early returns below —
	// reports that it observed the current spec. The deferred status patch
	// flushes it regardless of which branch returns.
	instance.Status.ObservedGeneration = instance.Generation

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

	result, err := r.dispatchSource(ctx, instance, tmpl)
	if err != nil {
		// controller-runtime discards a non-zero Result when err != nil, so
		// returning `result` here would be misleading — return an empty one.
		return ctrl.Result{}, err
	}

	expose := effectiveExpose(tmpl)
	if err := r.reconcileHTTPRoute(ctx, instance, expose); err != nil {
		// Route failure shouldn't mask deployment readiness — the condition is
		// already set inside reconcileHTTPRoute. Return the error so the manager
		// retries with backoff. The error path discards Result anyway, so any
		// pending requeue (e.g. Helm pending) is dropped here intentionally.
		return ctrl.Result{}, err
	}

	if !wasReady && instance.Status.Ready && r.Recorder != nil {
		r.Recorder.Event(instance, corev1.EventTypeNormal, "Ready",
			fmt.Sprintf("AppInstance %s is ready", instance.Name))
	}

	return result, nil
}

// dispatchSource routes to the source-type handler. CEL admission validation
// guarantees exactly one source is set, so the default branch is defensive
// only. Returns a ctrl.Result so source handlers can request a requeue
// (Helm in particular re-checks release status on a 15s timer because its
// chart resources aren't covered by an Owns watch).
func (r *AppInstanceReconciler) dispatchSource(ctx context.Context, instance *devhubv1alpha1.AppInstance, tmpl *devhubv1alpha1.AppTemplate) (ctrl.Result, error) {
	switch {
	case tmpl.Spec.Source.Builtin != nil:
		return r.reconcileBuiltin(ctx, instance, tmpl)
	case tmpl.Spec.Source.Custom != nil:
		return r.reconcileCustom(ctx, instance, tmpl)
	case tmpl.Spec.Source.Helm != nil:
		return r.reconcileHelm(ctx, instance, tmpl)
	case tmpl.Spec.Source.Manifest != nil:
		return r.reconcileManifest(ctx, instance, tmpl)
	default:
		condition.Set(&instance.Status.Conditions, instance.Generation, devhubv1alpha1.ConditionReady,
			metav1.ConditionFalse, devhubv1alpha1.ReasonNoSource, "AppTemplate has no source type configured")
		instance.Status.Phase = "Failed"
		return ctrl.Result{}, nil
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
			if !templates.IsReleaseNotFound(err) {
				// Escape hatch: an operator can break a permanently stuck
				// Terminating AppInstance by annotating it. We then drop the
				// finalizer despite the failure, accepting that the Helm
				// release may leak — logged and evented for manual cleanup.
				if instance.Annotations[forceDeleteAnnotation] == "true" {
					log.Error(err, "Helm uninstall failed; force-delete annotation set, removing finalizer anyway",
						"name", instance.Name, "leakedRelease", instance.Name)
					if r.Recorder != nil {
						r.Recorder.Eventf(instance, corev1.EventTypeWarning, "ForceDeleted",
							"Helm uninstall failed (%v); force-delete removed finalizer — Helm release %q may be leaked in namespace %s",
							err, instance.Name, instance.Namespace)
					}
				} else {
					log.Error(err, "Helm uninstall failed; will retry", "name", instance.Name)
					return ctrl.Result{}, fmt.Errorf("helm uninstall: %w", err)
				}
			} else {
				log.Info("Helm uninstall: no release found (benign)", "name", instance.Name)
			}
		}
	}

	controllerutil.RemoveFinalizer(instance, appInstanceFinalizer)
	if r.Recorder != nil {
		r.Recorder.Event(instance, corev1.EventTypeNormal, "Deleted",
			fmt.Sprintf("AppInstance %s finalized", instance.Name))
	}
	return ctrl.Result{}, r.Update(ctx, instance)
}

func (r *AppInstanceReconciler) SetupWithManager(mgr ctrl.Manager) error {
	b := ctrl.NewControllerManagedBy(mgr).
		Named("appinstance").
		For(&devhubv1alpha1.AppInstance{}, builder.WithPredicates(predicate.GenerationChangedPredicate{})).
		Owns(&appsv1.Deployment{}).
		Owns(&corev1.Service{}).
		Owns(&corev1.PersistentVolumeClaim{}).
		Owns(&corev1.Secret{}).
		// Re-reconcile every AppInstance whose spec.templateRef points at an
		// edited AppTemplate so display-name/description/expose changes
		// propagate. The field index is registered by AppTemplateReconciler;
		// IndexField is process-global so both controllers see it.
		Watches(
			&devhubv1alpha1.AppTemplate{},
			handler.EnqueueRequestsFromMapFunc(func(ctx context.Context, obj client.Object) []reconcile.Request {
				tmpl, ok := obj.(*devhubv1alpha1.AppTemplate)
				if !ok {
					return nil
				}
				var instances devhubv1alpha1.AppInstanceList
				if err := r.List(ctx, &instances, client.MatchingFields{appInstanceTemplateRefIndex: tmpl.Name}); err != nil {
					return nil
				}
				reqs := make([]reconcile.Request, 0, len(instances.Items))
				for i := range instances.Items {
					reqs = append(reqs, reconcile.Request{
						NamespacedName: types.NamespacedName{
							Name:      instances.Items[i].Name,
							Namespace: instances.Items[i].Namespace,
						},
					})
				}
				return reqs
			}),
			builder.WithPredicates(predicate.GenerationChangedPredicate{}),
		)
	if r.Routing != nil {
		b = b.Owns(&gatewayv1.HTTPRoute{})
	}
	return b.Complete(r)
}

// envOverridesToCore is shared by reconcileBuiltin / reconcileCustom.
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
