package controller

import (
	"context"
	"fmt"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/builder"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	logf "sigs.k8s.io/controller-runtime/pkg/log"
	"sigs.k8s.io/controller-runtime/pkg/predicate"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	"github.com/srkn0/devhub-operator/internal/condition"
	"github.com/srkn0/devhub-operator/internal/patcher"
)

const devEnvFinalizer = "developerenvironment.devhub.srkn.me/finalizer"

// DeveloperEnvironmentReconciler reconciles a DeveloperEnvironment object.
type DeveloperEnvironmentReconciler struct {
	client.Client
	Scheme   *runtime.Scheme
	Recorder record.EventRecorder
}

// +kubebuilder:rbac:groups=devhub.srkn.me,resources=developerenvironments,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=developerenvironments/status,verbs=get;update;patch
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=developerenvironments/finalizers,verbs=update
// +kubebuilder:rbac:groups=core,resources=namespaces,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=resourcequotas,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=networking.k8s.io,resources=networkpolicies,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=events,verbs=create;patch

func (r *DeveloperEnvironmentReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	log := logf.FromContext(ctx)

	devEnv := &devhubv1alpha1.DeveloperEnvironment{}
	if err := r.Get(ctx, req.NamespacedName, devEnv); err != nil {
		return ctrl.Result{}, client.IgnoreNotFound(err)
	}

	// Deletion path. OwnerReferences cascade-GC the owned Namespace (and
	// everything in it via Kubernetes GC). We don't need a separate "stop
	// pods first" step because the Namespace deletion handles that.
	if !devEnv.DeletionTimestamp.IsZero() {
		// No finalizer = either we already finalized on a prior reconcile
		// (event was emitted then) or the CR was created without one. Either
		// way, re-emitting the "Deleted" event here would be a duplicate.
		if !controllerutil.ContainsFinalizer(devEnv, devEnvFinalizer) {
			return ctrl.Result{}, nil
		}
		controllerutil.RemoveFinalizer(devEnv, devEnvFinalizer)
		if r.Recorder != nil {
			r.Recorder.Event(devEnv, corev1.EventTypeNormal, "Deleted",
				fmt.Sprintf("DeveloperEnvironment %s finalized", devEnv.Name))
		}
		return ctrl.Result{}, r.Update(ctx, devEnv)
	}

	// See workspace_controller.go for why this doesn't return early — short
	// version: GenerationChangedPredicate filters the watch event triggered
	// by a finalizer-only Update, so a "return; wait for re-enqueue" pattern
	// never gets a re-enqueue.
	if controllerutil.AddFinalizer(devEnv, devEnvFinalizer) {
		if err := r.Update(ctx, devEnv); err != nil {
			return ctrl.Result{}, err
		}
	}

	orig := devEnv.DeepCopy()
	defer patcher.DeferStatus(ctx, r.Client, devEnv, orig)()

	nsName := "devhub-" + devEnv.Name
	wasReady := condition.IsTrue(devEnv.Status.Conditions, devhubv1alpha1.ConditionNamespaceReady)

	if devEnv.Status.Phase == "" {
		devEnv.Status.Phase = "Provisioning"
		condition.Set(&devEnv.Status.Conditions, devEnv.Generation, devhubv1alpha1.ConditionNamespaceReady,
			metav1.ConditionUnknown, devhubv1alpha1.ReasonReconciling, "Starting reconciliation")
	}

	if err := r.reconcileNamespace(ctx, devEnv, nsName); err != nil {
		log.Error(err, "Failed to reconcile namespace")
		condition.Set(&devEnv.Status.Conditions, devEnv.Generation, devhubv1alpha1.ConditionNamespaceReady,
			metav1.ConditionFalse, "NamespaceFailed", err.Error())
		return ctrl.Result{}, err
	}
	if err := r.reconcileNetworkPolicy(ctx, nsName); err != nil {
		log.Error(err, "Failed to reconcile NetworkPolicy")
		condition.Set(&devEnv.Status.Conditions, devEnv.Generation, devhubv1alpha1.ConditionNamespaceReady,
			metav1.ConditionFalse, "NetworkPolicyFailed", err.Error())
		return ctrl.Result{}, err
	}
	if err := r.reconcileResourceQuota(ctx, nsName); err != nil {
		log.Error(err, "Failed to reconcile ResourceQuota")
		condition.Set(&devEnv.Status.Conditions, devEnv.Generation, devhubv1alpha1.ConditionNamespaceReady,
			metav1.ConditionFalse, "ResourceQuotaFailed", err.Error())
		return ctrl.Result{}, err
	}

	devEnv.Status.NamespaceName = nsName
	devEnv.Status.Phase = "Ready"
	condition.Set(&devEnv.Status.Conditions, devEnv.Generation, devhubv1alpha1.ConditionNamespaceReady,
		metav1.ConditionTrue, devhubv1alpha1.ReasonProvisioned,
		fmt.Sprintf("Namespace %s provisioned with NetworkPolicy and ResourceQuota", nsName))

	if !wasReady && r.Recorder != nil {
		r.Recorder.Event(devEnv, corev1.EventTypeNormal, "Provisioned",
			fmt.Sprintf("Environment %s ready (namespace: %s)", devEnv.Name, nsName))
	}

	devEnv.Status.ObservedGeneration = devEnv.Generation
	return ctrl.Result{}, nil
}

func (r *DeveloperEnvironmentReconciler) SetupWithManager(mgr ctrl.Manager) error {
	return ctrl.NewControllerManagedBy(mgr).
		Named("developerenvironment").
		For(&devhubv1alpha1.DeveloperEnvironment{}, builder.WithPredicates(predicate.GenerationChangedPredicate{})).
		Owns(&corev1.Namespace{}).
		// Owns(&NetworkPolicy{}) and Owns(&ResourceQuota{}) are intentionally
		// omitted: those live inside the owned Namespace and are cascade-GC'd
		// when the namespace is deleted. The DeveloperEnvironment doesn't own
		// them directly (cross-namespace ownership is not supported).
		Complete(r)
}
