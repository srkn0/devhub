package controller

import (
	"context"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	logf "sigs.k8s.io/controller-runtime/pkg/log"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	cond "github.com/srkn0/devhub-operator/internal/condition"
	"github.com/srkn0/devhub-operator/internal/templates"
)

// reconcileManifest handles AppInstances whose AppTemplate embeds raw
// Kubernetes YAML. Objects are parsed into Unstructured and apply'd one by
// one; readiness here is "all objects applied" (we can't generically check
// pod-readiness on arbitrary manifests — that's the user's responsibility
// to express via the AppTemplate).
func (r *AppInstanceReconciler) reconcileManifest(ctx context.Context, instance *devhubv1alpha1.AppInstance, tmpl *devhubv1alpha1.AppTemplate) (ctrl.Result, error) {
	log := logf.FromContext(ctx)
	log.Info("Provisioning from manifest source", "name", instance.Name)

	objs, err := templates.ParseManifestObjects(instance.Namespace, tmpl.Spec.Source.Manifest.Inline)
	if err != nil {
		log.Error(err, "Manifest parse failed", "name", instance.Name)
		cond.Set(&instance.Status.Conditions, instance.Generation, devhubv1alpha1.ConditionReady,
			metav1.ConditionFalse, devhubv1alpha1.ReasonManifestInvalid, err.Error())
		instance.Status.Phase = "Failed"
		return ctrl.Result{}, nil
	}

	clientObjs := make([]client.Object, len(objs))
	for i := range objs {
		clientObjs[i] = &objs[i]
	}

	return ctrl.Result{}, r.applyObjects(ctx, instance, clientObjs, func() (bool, error) {
		// Manifest sources are "applied = ready" — there's no canonical
		// readiness signal we can derive from arbitrary user YAML.
		return true, nil
	})
}
