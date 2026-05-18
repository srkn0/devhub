package controller

import (
	"context"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	ctrl "sigs.k8s.io/controller-runtime"
	logf "sigs.k8s.io/controller-runtime/pkg/log"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	cond "github.com/srkn0/devhub-operator/internal/condition"
	"github.com/srkn0/devhub-operator/internal/templates"
)

// reconcileFields handles AppInstances backed by a custom container image
// declared inline in the AppTemplate (no Helm chart, no kubectl manifest).
// The fields-source defines image / ports / env / storage / resources; the
// template package builds the corresponding Deployment + Service + (optional) PVC.
func (r *AppInstanceReconciler) reconcileFields(ctx context.Context, instance *devhubv1alpha1.AppInstance, tmpl *devhubv1alpha1.AppTemplate) (ctrl.Result, error) {
	log := logf.FromContext(ctx)
	log.Info("Provisioning from fields source", "name", instance.Name)

	src := tmpl.Spec.Source.Fields
	if instance.Spec.Storage != "" {
		// Deep-copy because Storage is the instance-level override and we
		// don't want to mutate the cached AppTemplate.
		src = src.DeepCopy()
		src.Storage = instance.Spec.Storage
	}

	objs, err := templates.BuildFieldsResources(instance.Namespace, instance.Name, src, envOverridesToCore(instance.Spec.EnvOverrides))
	if err != nil {
		log.Error(err, "Failed to build fields resources", "name", instance.Name)
		cond.Set(&instance.Status.Conditions, instance.Generation, devhubv1alpha1.ConditionReady,
			metav1.ConditionFalse, devhubv1alpha1.ReasonBuildFailed, err.Error())
		instance.Status.Phase = "Failed"
		return ctrl.Result{}, nil
	}

	return ctrl.Result{}, r.applyObjects(ctx, instance, objs, func() (bool, error) {
		return r.appInstanceDeploymentReady(ctx, instance.Namespace, instance.Name)
	})
}
