package controller

import (
	"context"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	logf "sigs.k8s.io/controller-runtime/pkg/log"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	"github.com/srkn0/devhub-operator/internal/templates"
)

type AppTemplateReconciler struct {
	client.Client
	Scheme   *runtime.Scheme
	Recorder record.EventRecorder
}

// +kubebuilder:rbac:groups=devhub.srkn.me,resources=apptemplates,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=apptemplates/status,verbs=get;update;patch
// +kubebuilder:rbac:groups=core,resources=events,verbs=create;patch

func (r *AppTemplateReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	log := logf.FromContext(ctx)

	tmpl := &devhubv1alpha1.AppTemplate{}
	if err := r.Get(ctx, req.NamespacedName, tmpl); err != nil {
		if apierrors.IsNotFound(err) {
			return ctrl.Result{}, nil
		}
		return ctrl.Result{}, err
	}

	log.Info("Reconciling AppTemplate", "name", tmpl.Name)

	var condition metav1.Condition
	if tmpl.Spec.Source.Builtin != nil {
		if _, ok := templates.Presets[tmpl.Spec.Source.Builtin.Preset]; ok {
			log.Info("AppTemplate preset valid", "name", tmpl.Name, "preset", tmpl.Spec.Source.Builtin.Preset)
			condition = metav1.Condition{
				Type:    "Available",
				Status:  metav1.ConditionTrue,
				Reason:  "ValidPreset",
				Message: "Builtin preset is valid",
			}
		} else {
			log.Info("AppTemplate unknown preset", "name", tmpl.Name, "preset", tmpl.Spec.Source.Builtin.Preset)
			condition = metav1.Condition{
				Type:    "Available",
				Status:  metav1.ConditionFalse,
				Reason:  "UnknownPreset",
				Message: "Unknown builtin preset: " + tmpl.Spec.Source.Builtin.Preset,
			}
		}
	} else {
		log.Info("AppTemplate has no source", "name", tmpl.Name)
		condition = metav1.Condition{
			Type:    "Available",
			Status:  metav1.ConditionFalse,
			Reason:  "NoSource",
			Message: "No source type specified",
		}
	}

	meta.SetStatusCondition(&tmpl.Status.Conditions, condition)
	return ctrl.Result{}, r.Status().Update(ctx, tmpl)
}

func (r *AppTemplateReconciler) SetupWithManager(mgr ctrl.Manager) error {
	return ctrl.NewControllerManagedBy(mgr).
		For(&devhubv1alpha1.AppTemplate{}).
		Complete(r)
}
