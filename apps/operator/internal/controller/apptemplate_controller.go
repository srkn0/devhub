package controller

import (
	"context"
	"fmt"

	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/builder"
	"sigs.k8s.io/controller-runtime/pkg/client"
	logf "sigs.k8s.io/controller-runtime/pkg/log"
	"sigs.k8s.io/controller-runtime/pkg/predicate"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	"github.com/srkn0/devhub-operator/internal/condition"
	"github.com/srkn0/devhub-operator/internal/patcher"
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

// Reconcile validates an AppTemplate's source. CEL enforces "exactly one
// source set" at admission, so the default branch here is unreachable in
// practice but kept defensively in case a CRD downgrade ever lets a malformed
// object through.
func (r *AppTemplateReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	log := logf.FromContext(ctx)

	tmpl := &devhubv1alpha1.AppTemplate{}
	if err := r.Get(ctx, req.NamespacedName, tmpl); err != nil {
		return ctrl.Result{}, client.IgnoreNotFound(err)
	}
	log.Info("Reconciling AppTemplate", "name", tmpl.Name)

	orig := tmpl.DeepCopy()
	defer patcher.DeferStatus(ctx, r.Client, tmpl, orig)()

	status, reason, msg := validateAppTemplateSource(tmpl)
	condition.Set(&tmpl.Status.Conditions, tmpl.Generation, devhubv1alpha1.ConditionReady, status, reason, msg)
	tmpl.Status.ObservedGeneration = tmpl.Generation
	return ctrl.Result{}, nil
}

// validateAppTemplateSource returns the (Condition.Status, Reason, Message)
// triple describing the AppTemplate's validity. Splitting this out makes the
// reconciler trivial and the validation rules trivially unit-testable.
func validateAppTemplateSource(tmpl *devhubv1alpha1.AppTemplate) (metav1.ConditionStatus, string, string) {
	switch {
	case tmpl.Spec.Source.Builtin != nil:
		preset := tmpl.Spec.Source.Builtin.Preset
		if _, ok := templates.Presets[preset]; !ok {
			return metav1.ConditionFalse, "UnknownPreset", "Unknown builtin preset: " + preset
		}
		return metav1.ConditionTrue, "ValidPreset", "Builtin preset is valid"

	case tmpl.Spec.Source.Fields != nil:
		src := tmpl.Spec.Source.Fields
		if src.Image == "" {
			return metav1.ConditionFalse, "MissingImage", "fields source requires a non-empty image"
		}
		if src.Resources != nil {
			if msg := validateResourceQuantities(src.Resources); msg != "" {
				return metav1.ConditionFalse, "InvalidResource", msg
			}
		}
		return metav1.ConditionTrue, "ValidFields", "Fields source is valid"

	case tmpl.Spec.Source.Helm != nil:
		src := tmpl.Spec.Source.Helm
		if src.Repo == "" || src.Chart == "" {
			return metav1.ConditionFalse, "IncompleteHelmSource", "helm source requires repo and chart"
		}
		return metav1.ConditionTrue, "ValidHelm", fmt.Sprintf("Helm chart %s/%s", src.Repo, src.Chart)

	case tmpl.Spec.Source.Manifest != nil:
		if _, err := templates.ParseManifestObjects("validate", tmpl.Spec.Source.Manifest.Inline); err != nil {
			return metav1.ConditionFalse, devhubv1alpha1.ReasonManifestInvalid, err.Error()
		}
		return metav1.ConditionTrue, "ValidManifest", "Manifest YAML is valid"

	default:
		// CEL XValidation on AppTemplateSource rejects this at admission.
		return metav1.ConditionFalse, devhubv1alpha1.ReasonNoSource, "No source type specified"
	}
}

func validateResourceQuantities(rs *devhubv1alpha1.ResourceSpec) string {
	if rs.CPU != "" {
		if _, err := resource.ParseQuantity(rs.CPU); err != nil {
			return fmt.Sprintf("invalid CPU quantity %q: %v", rs.CPU, err)
		}
	}
	if rs.Memory != "" {
		if _, err := resource.ParseQuantity(rs.Memory); err != nil {
			return fmt.Sprintf("invalid memory quantity %q: %v", rs.Memory, err)
		}
	}
	return ""
}

func (r *AppTemplateReconciler) SetupWithManager(mgr ctrl.Manager) error {
	return ctrl.NewControllerManagedBy(mgr).
		Named("apptemplate").
		For(&devhubv1alpha1.AppTemplate{}, builder.WithPredicates(predicate.GenerationChangedPredicate{})).
		Complete(r)
}
