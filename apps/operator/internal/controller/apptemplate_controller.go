package controller

import (
	"context"
	"fmt"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	"k8s.io/apimachinery/pkg/api/resource"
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

	switch {
	case tmpl.Spec.Source.Builtin != nil:
		if _, ok := templates.Presets[tmpl.Spec.Source.Builtin.Preset]; ok {
			log.Info("AppTemplate preset valid", "name", tmpl.Name, "preset", tmpl.Spec.Source.Builtin.Preset)
			condition = metav1.Condition{
				Type: "Available", Status: metav1.ConditionTrue,
				Reason: "ValidPreset", Message: "Builtin preset is valid",
			}
		} else {
			log.Info("AppTemplate unknown preset", "name", tmpl.Name, "preset", tmpl.Spec.Source.Builtin.Preset)
			condition = metav1.Condition{
				Type: "Available", Status: metav1.ConditionFalse,
				Reason: "UnknownPreset", Message: "Unknown builtin preset: " + tmpl.Spec.Source.Builtin.Preset,
			}
		}

	case tmpl.Spec.Source.Fields != nil:
		src := tmpl.Spec.Source.Fields
		if src.Image == "" {
			log.Info("AppTemplate fields source missing image", "name", tmpl.Name)
			condition = metav1.Condition{
				Type: "Available", Status: metav1.ConditionFalse,
				Reason: "MissingImage", Message: "fields source requires a non-empty image",
			}
		} else if src.Resources != nil {
			// Pre-validate resource quantities to prevent MustParse panic at instance reconcile time
			var quantityErr string
			if src.Resources.CPU != "" {
				if _, err := resource.ParseQuantity(src.Resources.CPU); err != nil {
					quantityErr = fmt.Sprintf("invalid CPU quantity %q: %v", src.Resources.CPU, err)
				}
			}
			if quantityErr == "" && src.Resources.Memory != "" {
				if _, err := resource.ParseQuantity(src.Resources.Memory); err != nil {
					quantityErr = fmt.Sprintf("invalid memory quantity %q: %v", src.Resources.Memory, err)
				}
			}
			if quantityErr != "" {
				log.Info("AppTemplate fields source invalid resource quantity", "name", tmpl.Name, "error", quantityErr)
				condition = metav1.Condition{
					Type: "Available", Status: metav1.ConditionFalse,
					Reason: "InvalidResource", Message: quantityErr,
				}
			} else {
				log.Info("AppTemplate fields source valid", "name", tmpl.Name, "image", src.Image)
				condition = metav1.Condition{
					Type: "Available", Status: metav1.ConditionTrue,
					Reason: "ValidFields", Message: "Fields source is valid",
				}
			}
		} else {
			log.Info("AppTemplate fields source valid", "name", tmpl.Name, "image", src.Image)
			condition = metav1.Condition{
				Type: "Available", Status: metav1.ConditionTrue,
				Reason: "ValidFields", Message: "Fields source is valid",
			}
		}

	case tmpl.Spec.Source.Helm != nil:
		src := tmpl.Spec.Source.Helm
		if src.Repo == "" || src.Chart == "" {
			log.Info("AppTemplate helm source incomplete", "name", tmpl.Name)
			condition = metav1.Condition{
				Type: "Available", Status: metav1.ConditionFalse,
				Reason: "IncompleteHelmSource", Message: "helm source requires repo and chart",
			}
		} else {
			log.Info("AppTemplate helm source valid", "name", tmpl.Name, "chart", src.Chart)
			condition = metav1.Condition{
				Type: "Available", Status: metav1.ConditionTrue,
				Reason: "ValidHelm", Message: fmt.Sprintf("Helm chart %s/%s", src.Repo, src.Chart),
			}
		}

	case tmpl.Spec.Source.Manifest != nil:
		if _, err := templates.ParseManifestObjects("validate", tmpl.Spec.Source.Manifest.Inline); err != nil {
			log.Info("AppTemplate manifest invalid", "name", tmpl.Name, "error", err)
			condition = metav1.Condition{
				Type: "Available", Status: metav1.ConditionFalse,
				Reason: "InvalidManifest", Message: err.Error(),
			}
		} else {
			log.Info("AppTemplate manifest valid", "name", tmpl.Name)
			condition = metav1.Condition{
				Type: "Available", Status: metav1.ConditionTrue,
				Reason: "ValidManifest", Message: "Manifest YAML is valid",
			}
		}

	default:
		log.Info("AppTemplate has no source type", "name", tmpl.Name)
		condition = metav1.Condition{
			Type: "Available", Status: metav1.ConditionFalse,
			Reason: "NoSource", Message: "No source type specified",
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
