package controller

import (
	"context"
	"fmt"

	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/builder"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	"sigs.k8s.io/controller-runtime/pkg/handler"
	logf "sigs.k8s.io/controller-runtime/pkg/log"
	"sigs.k8s.io/controller-runtime/pkg/predicate"
	"sigs.k8s.io/controller-runtime/pkg/reconcile"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	"github.com/srkn0/devhub-operator/internal/condition"
	"github.com/srkn0/devhub-operator/internal/patcher"
)

const envFinalizer = "environment.devhub.srkn.me/finalizer"

// EnvironmentReconciler reconciles a Environment object.
type EnvironmentReconciler struct {
	client.Client
	Scheme   *runtime.Scheme
	Recorder record.EventRecorder
}

// +kubebuilder:rbac:groups=devhub.srkn.me,resources=environments,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=environments/status,verbs=get;update;patch
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=environments/finalizers,verbs=update
// +kubebuilder:rbac:groups=core,resources=namespaces,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=resourcequotas,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=limitranges,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=networking.k8s.io,resources=networkpolicies,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=events,verbs=create;patch

func (r *EnvironmentReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	log := logf.FromContext(ctx)

	env := &devhubv1alpha1.Environment{}
	if err := r.Get(ctx, req.NamespacedName, env); err != nil {
		return ctrl.Result{}, client.IgnoreNotFound(err)
	}

	// Deletion path. OwnerReferences cascade-GC the owned Namespace (and
	// everything in it via Kubernetes GC). We don't need a separate "stop
	// pods first" step because the Namespace deletion handles that.
	if !env.DeletionTimestamp.IsZero() {
		// No finalizer = either we already finalized on a prior reconcile
		// (event was emitted then) or the CR was created without one. Either
		// way, re-emitting the "Deleted" event here would be a duplicate.
		if !controllerutil.ContainsFinalizer(env, envFinalizer) {
			return ctrl.Result{}, nil
		}
		controllerutil.RemoveFinalizer(env, envFinalizer)
		if r.Recorder != nil {
			r.Recorder.Event(env, corev1.EventTypeNormal, "Deleted",
				fmt.Sprintf("Environment %s finalized", env.Name))
		}
		return ctrl.Result{}, r.Update(ctx, env)
	}

	// See workspace_controller.go for why this doesn't return early — short
	// version: GenerationChangedPredicate filters the watch event triggered
	// by a finalizer-only Update, so a "return; wait for re-enqueue" pattern
	// never gets a re-enqueue.
	if controllerutil.AddFinalizer(env, envFinalizer) {
		if err := r.Update(ctx, env); err != nil {
			return ctrl.Result{}, err
		}
	}

	orig := env.DeepCopy()
	defer patcher.DeferStatus(ctx, r.Client, env, orig)()

	nsName := "devhub-" + env.Name
	wasReady := condition.IsTrue(env.Status.Conditions, devhubv1alpha1.ConditionNamespaceReady)

	// Environment is cluster-scoped so metadata.name may be up to 253 chars,
	// but the derived namespace must be a <=63-char DNS-1123 label. An
	// over-long name fails the namespace Create on every reconcile forever.
	// Treat it as a terminal config error: set Failed + Ready=False and
	// return WITHOUT an error so the worker doesn't hot-loop retrying
	// something only an edit to metadata.name can fix.
	if len(nsName) > 63 {
		msg := fmt.Sprintf("derived namespace name %q is %d chars; must be <=63 (DNS-1123 label) — shorten metadata.name", nsName, len(nsName))
		log.Info("Environment name too long for derived namespace", "nsName", nsName, "length", len(nsName))
		env.Status.Phase = "Failed"
		condition.Set(&env.Status.Conditions, env.Generation, devhubv1alpha1.ConditionNamespaceReady,
			metav1.ConditionFalse, "NamespaceNameTooLong", msg)
		if !wasReady && r.Recorder != nil {
			r.Recorder.Event(env, corev1.EventTypeWarning, "NamespaceNameTooLong", msg)
		}
		return ctrl.Result{}, nil
	}

	if env.Status.Phase == "" {
		env.Status.Phase = "Provisioning"
		condition.Set(&env.Status.Conditions, env.Generation, devhubv1alpha1.ConditionNamespaceReady,
			metav1.ConditionUnknown, devhubv1alpha1.ReasonReconciling, "Starting reconciliation")
	}

	if err := r.reconcileNamespace(ctx, env, nsName); err != nil {
		log.Error(err, "Failed to reconcile namespace")
		condition.Set(&env.Status.Conditions, env.Generation, devhubv1alpha1.ConditionNamespaceReady,
			metav1.ConditionFalse, "NamespaceFailed", err.Error())
		return ctrl.Result{}, err
	}
	if err := r.reconcileNetworkPolicy(ctx, env, nsName); err != nil {
		log.Error(err, "Failed to reconcile NetworkPolicy")
		condition.Set(&env.Status.Conditions, env.Generation, devhubv1alpha1.ConditionNamespaceReady,
			metav1.ConditionFalse, "NetworkPolicyFailed", err.Error())
		return ctrl.Result{}, err
	}
	if err := r.reconcileLimitRange(ctx, env, nsName); err != nil {
		log.Error(err, "Failed to reconcile LimitRange")
		condition.Set(&env.Status.Conditions, env.Generation, devhubv1alpha1.ConditionNamespaceReady,
			metav1.ConditionFalse, "LimitRangeFailed", err.Error())
		return ctrl.Result{}, err
	}
	if err := r.reconcileResourceQuota(ctx, env, nsName); err != nil {
		log.Error(err, "Failed to reconcile ResourceQuota")
		condition.Set(&env.Status.Conditions, env.Generation, devhubv1alpha1.ConditionNamespaceReady,
			metav1.ConditionFalse, "ResourceQuotaFailed", err.Error())
		return ctrl.Result{}, err
	}

	env.Status.NamespaceName = nsName
	env.Status.Phase = "Ready"
	condition.Set(&env.Status.Conditions, env.Generation, devhubv1alpha1.ConditionNamespaceReady,
		metav1.ConditionTrue, devhubv1alpha1.ReasonProvisioned,
		fmt.Sprintf("Namespace %s provisioned with NetworkPolicy and ResourceQuota", nsName))

	if !wasReady && r.Recorder != nil {
		r.Recorder.Event(env, corev1.EventTypeNormal, "Provisioned",
			fmt.Sprintf("Environment %s ready (namespace: %s)", env.Name, nsName))
	}

	env.Status.ObservedGeneration = env.Generation
	return ctrl.Result{}, nil
}

func (r *EnvironmentReconciler) SetupWithManager(mgr ctrl.Manager) error {
	// mapToEnvironment turns a NetworkPolicy/ResourceQuota event into a
	// reconcile request for the Environment named by the object's
	// devhub.srkn.me/environment label.
	mapToEnvironment := func(_ context.Context, obj client.Object) []reconcile.Request {
		envName := obj.GetLabels()[envLabel]
		if envName == "" {
			return nil
		}
		// Environment is cluster-scoped, so Namespace stays empty.
		return []reconcile.Request{{NamespacedName: types.NamespacedName{Name: envName}}}
	}

	return ctrl.NewControllerManagedBy(mgr).
		Named("environment").
		For(&devhubv1alpha1.Environment{}, builder.WithPredicates(predicate.GenerationChangedPredicate{})).
		Owns(&corev1.Namespace{}).
		// Owns(&NetworkPolicy{}) and Owns(&ResourceQuota{}) can't be used:
		// those live inside the owned Namespace and cross-namespace
		// OwnerReferences are unsupported. They ARE cascade-GC'd when the
		// namespace is deleted, but a DIRECT deletion of just the policy or
		// quota would otherwise go unhealed. The label-based Watches() below
		// maps such a deletion back to its Environment so the next reconcile
		// re-creates it.
		Watches(
			&networkingv1.NetworkPolicy{},
			handler.EnqueueRequestsFromMapFunc(mapToEnvironment),
		).
		Watches(
			&corev1.ResourceQuota{},
			handler.EnqueueRequestsFromMapFunc(mapToEnvironment),
		).
		Complete(r)
}
