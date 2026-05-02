package controller

import (
	"fmt"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
)

// finalizeWorkspace will perform the required operations before delete the CR.
func (r *WorkspaceReconciler) doFinalizerOperationsForWorkspace(cr *devhubv1alpha1.Workspace) {
	// TODO(user): Add the cleanup steps that the operator
	// needs to do before the CR can be deleted. Examples
	// of finalizers include performing backups and deleting
	// resources that are not owned by this CR, like a PVC.

	// Note: It is not recommended to use finalizers with the purpose of deleting resources which are
	// created and managed in the reconciliation. These ones, such as the Deployment created on this reconcile,
	// are defined as dependent of the custom resource. See that we use the method ctrl.SetControllerReference.
	// to set the ownerRef which means that the Deployment will be deleted by the Kubernetes API.
	// More info: https://kubernetes.io/docs/tasks/administer-cluster/use-cascading-deletion/

	// The following implementation will raise an event
	r.Recorder.Event(cr, "Warning", "Deleting",
		fmt.Sprintf("Custom Resource %s is being deleted from the namespace %s",
			cr.Name,
			cr.Namespace))
}

// labelsForWorkspace returns the labels for selecting the resources
// More info: https://kubernetes.io/docs/concepts/overview/working-with-objects/common-labels/
func labelsForWorkspace() map[string]string {
	return map[string]string{
		"app.kubernetes.io/name":       "workspace-operator",
		"app.kubernetes.io/managed-by": "WorkspaceController",
	}
}
