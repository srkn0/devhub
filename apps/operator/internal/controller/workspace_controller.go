package controller

import (
	"context"

	appsv1 "k8s.io/api/apps/v1"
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
	gatewayv1 "sigs.k8s.io/gateway-api/apis/v1"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	"github.com/srkn0/devhub-operator/internal/condition"
	"github.com/srkn0/devhub-operator/internal/patcher"
	"github.com/srkn0/devhub-operator/internal/routing"
)

const workspaceFinalizer = "workspace.devhub.srkn.me/finalizer"

// WorkspaceReconciler reconciles a Workspace object.
type WorkspaceReconciler struct {
	client.Client
	Scheme   *runtime.Scheme
	Recorder record.EventRecorder
	Routing  *routing.Config
}

// +kubebuilder:rbac:groups=devhub.srkn.me,resources=workspaces,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=workspaces/status,verbs=get;update;patch
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=workspaces/finalizers,verbs=update
// +kubebuilder:rbac:groups=apps,resources=deployments,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=services,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=persistentvolumeclaims,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=secrets,verbs=get;list;watch
// +kubebuilder:rbac:groups=core,resources=pods,verbs=get;list;watch
// +kubebuilder:rbac:groups=core,resources=events,verbs=create;patch
// +kubebuilder:rbac:groups=gateway.networking.k8s.io,resources=httproutes,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=gateway.networking.k8s.io,resources=httproutes/status,verbs=get

func (r *WorkspaceReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	log := logf.FromContext(ctx)

	ws := &devhubv1alpha1.Workspace{}
	if err := r.Get(ctx, req.NamespacedName, ws); err != nil {
		return ctrl.Result{}, client.IgnoreNotFound(err)
	}

	// Deletion path. OwnerReferences cascade-GC the owned Deployment, Service,
	// PVC, and HTTPRoute — the finalizer is here for two reasons: (a) it lets
	// us emit a "Deleted" event before disappearing, and (b) future-proofs us
	// for cleanup steps that don't fit GC (e.g. external state).
	if !ws.DeletionTimestamp.IsZero() {
		if !controllerutil.ContainsFinalizer(ws, workspaceFinalizer) {
			return ctrl.Result{}, nil
		}
		controllerutil.RemoveFinalizer(ws, workspaceFinalizer)
		if r.Recorder != nil {
			r.Recorder.Event(ws, corev1.EventTypeNormal, "Deleted", "Workspace finalized")
		}
		return ctrl.Result{}, r.Update(ctx, ws)
	}

	// Add the finalizer if missing. We DON'T return early after the Update:
	// GenerationChangedPredicate on For() filters watch events where
	// metadata.generation didn't change, and finalizer adds touch only
	// metadata.finalizers — not spec — so generation stays put and the
	// follow-up reconcile never fires. controller-runtime's Update updates
	// the in-memory object's resourceVersion in place, so it's safe to
	// continue using `ws` after this call.
	if controllerutil.AddFinalizer(ws, workspaceFinalizer) {
		if err := r.Update(ctx, ws); err != nil {
			return ctrl.Result{}, err
		}
	}

	// Deferred status patch — diffs orig against ws at function exit and
	// emits a single Status().Patch if anything changed. Replaces the
	// ad-hoc r.Status().Update() peppered across the old code.
	orig := ws.DeepCopy()
	defer patcher.DeferStatus(ctx, r.Client, ws, orig)()

	wasReady := ws.Status.Ready

	if ws.Status.Phase == "" {
		ws.Status.Phase = "Provisioning"
		condition.Set(&ws.Status.Conditions, ws.Generation, devhubv1alpha1.ConditionReady,
			metav1.ConditionUnknown, devhubv1alpha1.ReasonReconciling, "Starting reconciliation")
	}

	if err := r.reconcilePVC(ctx, ws); err != nil {
		condition.Set(&ws.Status.Conditions, ws.Generation, devhubv1alpha1.ConditionReady,
			metav1.ConditionFalse, "PVCFailed", err.Error())
		return ctrl.Result{}, err
	}
	if err := r.reconcileDeployment(ctx, ws); err != nil {
		condition.Set(&ws.Status.Conditions, ws.Generation, devhubv1alpha1.ConditionReady,
			metav1.ConditionFalse, "DeploymentFailed", err.Error())
		return ctrl.Result{}, err
	}
	if err := r.reconcileService(ctx, ws); err != nil {
		condition.Set(&ws.Status.Conditions, ws.Generation, devhubv1alpha1.ConditionReady,
			metav1.ConditionFalse, "ServiceFailed", err.Error())
		return ctrl.Result{}, err
	}
	if r.Routing != nil {
		if err := r.reconcileHTTPRoute(ctx, ws); err != nil {
			condition.Set(&ws.Status.Conditions, ws.Generation, devhubv1alpha1.ConditionRouteReady,
				metav1.ConditionFalse, "RouteFailed", err.Error())
			return ctrl.Result{}, err
		}
	}

	ready, err := r.deploymentReady(ctx, ws)
	if err != nil {
		log.Error(err, "readiness check failed")
		// Non-fatal: leave Status.Ready unchanged, the Owns(&Deployment{})
		// watch will requeue us on the next status update.
	}
	ws.Status.Ready = ready
	if ready {
		ws.Status.Phase = "Ready"
		condition.Set(&ws.Status.Conditions, ws.Generation, devhubv1alpha1.ConditionReady,
			metav1.ConditionTrue, devhubv1alpha1.ReasonDeploymentReady, "Workspace deployment is ready")
		if !wasReady && r.Recorder != nil {
			r.Recorder.Event(ws, corev1.EventTypeNormal, "Ready", "Workspace is ready")
		}
	} else {
		ws.Status.Phase = "Provisioning"
		condition.Set(&ws.Status.Conditions, ws.Generation, devhubv1alpha1.ConditionReady,
			metav1.ConditionFalse, "DeploymentNotReady", "Workspace deployment is not yet ready")
	}

	ws.Status.ObservedGeneration = ws.Generation
	return ctrl.Result{}, nil
}

// SetupWithManager wires the controller. GenerationChangedPredicate on the
// primary For() stops the reconciler from chasing its own status writes, which
// was the underlying reason for the old `RequeueAfter: 10s` poll. Owned-resource
// watches don't get the predicate — child status flips (Deployment readiness)
// MUST re-trigger us.
func (r *WorkspaceReconciler) SetupWithManager(mgr ctrl.Manager) error {
	b := ctrl.NewControllerManagedBy(mgr).
		Named("workspace").
		For(&devhubv1alpha1.Workspace{}, builder.WithPredicates(predicate.GenerationChangedPredicate{})).
		Owns(&appsv1.Deployment{}).
		Owns(&corev1.Service{}).
		Owns(&corev1.PersistentVolumeClaim{})
	if r.Routing != nil {
		b = b.Owns(&gatewayv1.HTTPRoute{})
	}
	return b.Complete(r)
}
