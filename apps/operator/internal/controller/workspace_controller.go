package controller

import (
	"context"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	logf "sigs.k8s.io/controller-runtime/pkg/log"
	gatewayv1 "sigs.k8s.io/gateway-api/apis/v1"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	"github.com/srkn0/devhub-operator/internal/routing"
)

const (
	workspaceFinalizer     = "workspace.srkn.me/finalizer"
	typeAvailableWorkspace = "Available"
)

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

	workspace := &devhubv1alpha1.Workspace{}
	if err := r.Get(ctx, req.NamespacedName, workspace); err != nil {
		if apierrors.IsNotFound(err) {
			return ctrl.Result{}, nil
		}
		return ctrl.Result{}, err
	}

	log.Info("Reconciling Workspace", "name", workspace.Name, "namespace", workspace.Namespace, "phase", workspace.Status.Phase)

	// Init status on first observation
	if len(workspace.Status.Conditions) == 0 {
		meta.SetStatusCondition(&workspace.Status.Conditions, metav1.Condition{
			Type:    typeAvailableWorkspace,
			Status:  metav1.ConditionUnknown,
			Reason:  "Reconciling",
			Message: "Starting reconciliation",
		})
		workspace.Status.Phase = "Provisioning"
		return ctrl.Result{}, r.Status().Update(ctx, workspace)
	}

	// Handle deletion — cascade deletes owned Deployment, Service, PVC
	if workspace.GetDeletionTimestamp() != nil {
		if controllerutil.ContainsFinalizer(workspace, workspaceFinalizer) {
			log.Info("Removing finalizer for Workspace", "name", workspace.Name)
			controllerutil.RemoveFinalizer(workspace, workspaceFinalizer)
			return ctrl.Result{}, r.Update(ctx, workspace)
		}
		return ctrl.Result{}, nil
	}

	// Add finalizer
	if !controllerutil.ContainsFinalizer(workspace, workspaceFinalizer) {
		log.Info("Adding finalizer", "name", workspace.Name)
		controllerutil.AddFinalizer(workspace, workspaceFinalizer)
		if err := r.Update(ctx, workspace); err != nil {
			return ctrl.Result{}, err
		}
	}

	// Ensure PVC
	pvc := &corev1.PersistentVolumeClaim{}
	pvcName := workspace.Name + "-config"
	if err := r.Get(ctx, types.NamespacedName{Name: pvcName, Namespace: workspace.Namespace}, pvc); err != nil {
		if !apierrors.IsNotFound(err) {
			return ctrl.Result{}, err
		}
		log.Info("Creating PVC", "name", pvcName)
		newPVC := &corev1.PersistentVolumeClaim{
			ObjectMeta: metav1.ObjectMeta{Name: pvcName, Namespace: workspace.Namespace},
			Spec: corev1.PersistentVolumeClaimSpec{
				AccessModes: []corev1.PersistentVolumeAccessMode{corev1.ReadWriteOnce},
				Resources: corev1.VolumeResourceRequirements{
					Requests: corev1.ResourceList{
						corev1.ResourceStorage: resource.MustParse("20Gi"),
					},
				},
			},
		}
		if err := ctrl.SetControllerReference(workspace, newPVC, r.Scheme); err != nil {
			return ctrl.Result{}, err
		}
		if err := r.Create(ctx, newPVC); err != nil && !apierrors.IsAlreadyExists(err) {
			return ctrl.Result{}, err
		}
	}

	// Resolve workspace hostname for routing-aware PROXY_DOMAIN.
	var proxyDomain string
	if r.Routing != nil {
		host, err := r.Routing.RenderHostname(workspace.Name, workspace.Namespace)
		if err != nil {
			return ctrl.Result{}, err
		}
		proxyDomain = host
	}

	// Ensure Deployment
	deploy := &appsv1.Deployment{}
	if err := r.Get(ctx, types.NamespacedName{Name: workspace.Name, Namespace: workspace.Namespace}, deploy); err != nil {
		if !apierrors.IsNotFound(err) {
			return ctrl.Result{}, err
		}
		log.Info("Creating Deployment", "name", workspace.Name)
		dep, err := r.deploymentForWorkspace(workspace, proxyDomain)
		if err != nil {
			return ctrl.Result{}, err
		}
		if err := ctrl.SetControllerReference(workspace, dep, r.Scheme); err != nil {
			return ctrl.Result{}, err
		}
		if err := r.Create(ctx, dep); err != nil && !apierrors.IsAlreadyExists(err) {
			return ctrl.Result{}, err
		}
	}

	// Ensure Service
	svc := &corev1.Service{}
	if err := r.Get(ctx, types.NamespacedName{Name: workspace.Name, Namespace: workspace.Namespace}, svc); err != nil {
		if !apierrors.IsNotFound(err) {
			return ctrl.Result{}, err
		}
		log.Info("Creating Service", "name", workspace.Name)
		// linuxserver/code-server serves plain HTTP on 8443; Traefik terminates TLS upstream.
		newSvc := &corev1.Service{
			ObjectMeta: metav1.ObjectMeta{Name: workspace.Name, Namespace: workspace.Namespace},
			Spec: corev1.ServiceSpec{
				Selector: labelsForWorkspace(workspace.Name),
				Ports: []corev1.ServicePort{{
					Name: "workspace",
					Port: 8443,
				}},
			},
		}
		if err := ctrl.SetControllerReference(workspace, newSvc, r.Scheme); err != nil {
			return ctrl.Result{}, err
		}
		if err := r.Create(ctx, newSvc); err != nil && !apierrors.IsAlreadyExists(err) {
			return ctrl.Result{}, err
		}
	}

	// Re-fetch to avoid 409 Conflict on Status().Update after r.Update (finalizer add)
	if err := r.Get(ctx, req.NamespacedName, workspace); err != nil {
		return ctrl.Result{}, err
	}

	// Ensure HTTPRoute (only when routing is configured). Sets workspace.Status.URL on success.
	if r.Routing != nil {
		if err := r.reconcileHTTPRoute(ctx, workspace); err != nil {
			return ctrl.Result{}, err
		}
	}

	// Check readiness
	current := &appsv1.Deployment{}
	if err := r.Get(ctx, types.NamespacedName{Name: workspace.Name, Namespace: workspace.Namespace}, current); err != nil {
		if !apierrors.IsNotFound(err) {
			log.Error(err, "Failed to get Deployment for readiness check", "name", workspace.Name)
		}
	} else {
		ready := current.Status.ReadyReplicas > 0
		if ready && workspace.Status.Phase != "Ready" {
			log.Info("Workspace is Ready", "name", workspace.Name)
			workspace.Status.Phase = "Ready"
			workspace.Status.Ready = true
			meta.SetStatusCondition(&workspace.Status.Conditions, metav1.Condition{
				Type:    typeAvailableWorkspace,
				Status:  metav1.ConditionTrue,
				Reason:  "DeploymentReady",
				Message: "Workspace deployment is ready",
			})
		} else if !ready && workspace.Status.Phase == "Ready" {
			workspace.Status.Phase = "Provisioning"
			workspace.Status.Ready = false
		}
	}
	if err := r.Status().Update(ctx, workspace); err != nil {
		return ctrl.Result{}, err
	}

	return ctrl.Result{RequeueAfter: 10 * time.Second}, nil
}

// SetupWithManager sets up the controller with the Manager.
func (r *WorkspaceReconciler) SetupWithManager(mgr ctrl.Manager) error {
	b := ctrl.NewControllerManagedBy(mgr).
		For(&devhubv1alpha1.Workspace{}).
		Owns(&appsv1.Deployment{}).
		Owns(&corev1.Service{}).
		Owns(&corev1.PersistentVolumeClaim{})
	if r.Routing != nil {
		b = b.Owns(&gatewayv1.HTTPRoute{})
	}
	return b.Complete(r)
}
