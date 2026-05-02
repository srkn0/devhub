/*
Copyright 2026.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
*/

package controller

import (
	"context"
	"fmt"
	"time"

	appsv1 "k8s.io/api/apps/v1"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"

	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	logf "sigs.k8s.io/controller-runtime/pkg/log"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
)

const workspaceFinalizer = "workspace.srkn.me/finalizer"

// Definitions to manage status conditions
const (
	// typeAvailableWorkspace represents the status of the Deployment reconciliation
	typeAvailableWorkspace = "Available"
	// typeDegradedWorkspace represents the status used when the custom resource is deleted and the finalizer operations are yet to occur.
	typeDegradedWorkspace = "Degraded"
)

// WorkspaceReconciler reconciles a Workspace object
type WorkspaceReconciler struct {
	client.Client
	Scheme   *runtime.Scheme
	Recorder record.EventRecorder
}

// +kubebuilder:rbac:groups=devhub.srkn.me,resources=workspaces,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=workspaces/status,verbs=get;update;patch
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=workspaces/finalizers,verbs=update
//+kubebuilder:rbac:groups=core,resources=events,verbs=create;patch
//+kubebuilder:rbac:groups=apps,resources=deployments,verbs=get;list;watch;create;update;patch;delete
//+kubebuilder:rbac:groups=core,resources=pods,verbs=get;list;watch

// Reconcile is part of the main kubernetes reconciliation loop which aims to
// move the current state of the cluster closer to the desired state.
// TODO(user): Modify the Reconcile function to compare the state specified by
// the Workspace object against the actual cluster state, and then
// perform operations to make the cluster state reflect the state specified by
// the user.
//
// For more details, check Reconcile and its Result here:
// - https://pkg.go.dev/sigs.k8s.io/controller-runtime@v0.21.0/pkg/reconcile
func (r *WorkspaceReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	log := logf.FromContext(ctx)

	// Fetch the Workspace instance
	// The purpose is check if the Custom Resource for the Kind Workspace
	// is applied on the cluster if not we return nil to stop the reconciliation
	workspace := &devhubv1alpha1.Workspace{}
	err := r.Get(ctx, req.NamespacedName, workspace)
	if err != nil {
		if apierrors.IsNotFound(err) {
			// If the custom resource is not found then it usually means that it was deleted or not created
			// In this way, we will stop the reconciliation
			log.Info("workspace resource not found. Ignoring since object must be deleted")
			return ctrl.Result{}, nil
		}
		// Error reading the object - requeue the request.
		log.Error(err, "Failed to get workspace")
		return ctrl.Result{}, err
	}

	// Let's just set the status as Unknown when no status is available
	if len(workspace.Status.Conditions) == 0 {
		meta.SetStatusCondition(&workspace.Status.Conditions, metav1.Condition{Type: typeAvailableWorkspace, Status: metav1.ConditionUnknown, Reason: "Reconciling", Message: "Starting reconciliation"})
		if err = r.Status().Update(ctx, workspace); err != nil {
			log.Error(err, "Failed to update Workspace status")
			return ctrl.Result{}, err
		}

		// Let's re-fetch the workspace Custom Resource after updating the status
		// so that we have the latest state of the resource on the cluster and we will avoid
		// raising the error "the object has been modified, please apply
		// your changes to the latest version and try again" which would re-trigger the reconciliation
		// if we try to update it again in the following operations
		if err := r.Get(ctx, req.NamespacedName, workspace); err != nil {
			log.Error(err, "Failed to re-fetch workspace")
			return ctrl.Result{}, err
		}
	}

	// Check if the Workspace instance is marked to be deleted, which is
	// indicated by the deletion timestamp being set.
	isWorkspaceMarkedToBeDeleted := workspace.GetDeletionTimestamp() != nil
	if isWorkspaceMarkedToBeDeleted {
		if controllerutil.ContainsFinalizer(workspace, workspaceFinalizer) {
			log.Info("Performing Finalizer Operations for Workspace before delete CR")

			// Let's add here a status "Downgrade" to reflect that this resource began its process to be terminated.
			meta.SetStatusCondition(&workspace.Status.Conditions, metav1.Condition{Type: typeDegradedWorkspace,
				Status: metav1.ConditionUnknown, Reason: "Finalizing",
				Message: fmt.Sprintf("Performing finalizer operations for the custom resource: %s ", workspace.Name)})

			if err := r.Status().Update(ctx, workspace); err != nil {
				log.Error(err, "Failed to update Workspace status")
				return ctrl.Result{}, err
			}

			// Perform all operations required before removing the finalizer and allow
			// the Kubernetes API to remove the custom resource.
			r.doFinalizerOperationsForWorkspace(workspace)

			// TODO(user): If you add operations to the doFinalizerOperationsForWorkspace method
			// then you need to ensure that all worked fine before deleting and updating the Downgrade status
			// otherwise, you should requeue here.

			// Re-fetch the workspace Custom Resource before updating the status
			// so that we have the latest state of the resource on the cluster and we will avoid
			// raising the error "the object has been modified, please apply
			// your changes to the latest version and try again" which would re-trigger the reconciliation
			if err := r.Get(ctx, req.NamespacedName, workspace); err != nil {
				log.Error(err, "Failed to re-fetch workspace")
				return ctrl.Result{}, err
			}

			meta.SetStatusCondition(&workspace.Status.Conditions, metav1.Condition{Type: typeDegradedWorkspace,
				Status: metav1.ConditionTrue, Reason: "Finalizing",
				Message: fmt.Sprintf("Finalizer operations for custom resource %s name were successfully accomplished", workspace.Name)})

			if err := r.Status().Update(ctx, workspace); err != nil {
				log.Error(err, "Failed to update Workspace status")
				return ctrl.Result{}, err
			}

			log.Info("Removing Finalizer for Workspace after successfully perform the operations")
			if ok := controllerutil.RemoveFinalizer(workspace, workspaceFinalizer); !ok {
				err = fmt.Errorf("finalizer for Workspace was not removed")
				log.Error(err, "Failed to remove finalizer for Workspace")
				return ctrl.Result{}, err
			}

			if err := r.Update(ctx, workspace); err != nil {
				log.Error(err, "Failed to remove finalizer for Workspace")
				return ctrl.Result{}, err
			}
		}
		return ctrl.Result{}, nil
	}

	found := &appsv1.Deployment{}
	err = r.Get(ctx, types.NamespacedName{Name: workspace.Name, Namespace: workspace.Namespace}, found)
	if err != nil && apierrors.IsNotFound(err) {
		// Define a new deployment
		dep, err := r.deploymentForWorkspace(workspace)
		if err != nil {
			log.Error(err, "Failed to define new Deployment resource for Workspace")

			// The following implementation will update the status
			meta.SetStatusCondition(&workspace.Status.Conditions, metav1.Condition{Type: typeAvailableWorkspace,
				Status: metav1.ConditionFalse, Reason: "Reconciling",
				Message: fmt.Sprintf("Failed to create Deployment for the custom resource (%s): (%s)", workspace.Name, err)})

			if err := r.Status().Update(ctx, workspace); err != nil {
				log.Error(err, "Failed to update Workspace status")
				return ctrl.Result{}, err
			}

			return ctrl.Result{}, err
		}
		// Set the ownerRef for the Deployment
		// More info: https://kubernetes.io/docs/concepts/overview/working-with-objects/owners-dependents/
		if err := ctrl.SetControllerReference(workspace, dep, r.Scheme); err != nil {
			return ctrl.Result{}, err
		}

		log.Info("Creating a new Deployment",
			"Deployment.Namespace", dep.Namespace, "Deployment.Name", dep.Name)
		if err = r.Create(ctx, dep); err != nil {
			log.Error(err, "Failed to create new Deployment",
				"Deployment.Namespace", dep.Namespace, "Deployment.Name", dep.Name)
			return ctrl.Result{}, err
		}

		// Deployment created successfully
		// We will requeue the reconciliation so that we can ensure the state
		// and move forward for the next operations
		return ctrl.Result{RequeueAfter: time.Minute}, nil
	} else if err != nil {
		log.Error(err, "Failed to get Deployment")
		// Let's return the error for the reconciliation be re-triggered again
		return ctrl.Result{}, err
	}
	return ctrl.Result{}, nil
}

// SetupWithManager sets up the controller with the Manager.
func (r *WorkspaceReconciler) SetupWithManager(mgr ctrl.Manager) error {
	return ctrl.NewControllerManagedBy(mgr).
		For(&devhubv1alpha1.Workspace{}).
		Named("workspace").
		Owns(&appsv1.Deployment{}).
		WithOptions(controller.Options{MaxConcurrentReconciles: 2}).
		Complete(r)
}
