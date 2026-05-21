package controller

import (
	"context"
	"fmt"
	"strings"

	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/record"
	"k8s.io/client-go/util/workqueue"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/builder"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/event"
	"sigs.k8s.io/controller-runtime/pkg/handler"
	logf "sigs.k8s.io/controller-runtime/pkg/log"
	"sigs.k8s.io/controller-runtime/pkg/predicate"
	"sigs.k8s.io/controller-runtime/pkg/reconcile"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	"github.com/srkn0/devhub-operator/internal/condition"
	"github.com/srkn0/devhub-operator/internal/patcher"
	"github.com/srkn0/devhub-operator/internal/templates"
)

// appInstanceTemplateRefIndex indexes AppInstance objects by spec.templateRef
// so AppTemplate reconciliation can list referencing instances without scanning
// the cache. Registered once on the manager from this controller's
// SetupWithManager.
const appInstanceTemplateRefIndex = ".spec.templateRef"

type AppTemplateReconciler struct {
	client.Client
	Scheme   *runtime.Scheme
	Recorder record.EventRecorder
}

// +kubebuilder:rbac:groups=devhub.srkn.me,resources=apptemplates,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=apptemplates/status,verbs=get;update;patch
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=appinstances,verbs=get;list;watch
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

	// Count AppInstances referencing this template, across all namespaces.
	// Uses the field index registered in SetupWithManager — falling back to a
	// full list would be O(instances) per reconcile.
	var instances devhubv1alpha1.AppInstanceList
	if err := r.List(ctx, &instances, client.MatchingFields{appInstanceTemplateRefIndex: tmpl.Name}); err != nil {
		log.Error(err, "list AppInstances for template", "template", tmpl.Name)
		return ctrl.Result{}, err
	}
	tmpl.Status.InstanceCount = int32(len(instances.Items))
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

	case tmpl.Spec.Source.Custom != nil:
		src := tmpl.Spec.Source.Custom
		if src.Image == "" {
			return metav1.ConditionFalse, "MissingImage", "custom source requires a non-empty image"
		}
		if src.Resources != nil {
			if msg := validateResourceQuantities(src.Resources); msg != "" {
				return metav1.ConditionFalse, "InvalidResource", msg
			}
		}
		return metav1.ConditionTrue, "ValidCustom", "Custom source is valid"

	case tmpl.Spec.Source.Helm != nil:
		src := tmpl.Spec.Source.Helm
		if src.Repo == "" {
			return metav1.ConditionFalse, "IncompleteHelmSource", "helm source requires repo"
		}
		// Classic repos need a chart name (it's the lookup key into
		// index.yaml). OCI refs may embed the chart in the URL itself
		// (oci://ghcr.io/stefanprodan/charts/podinfo), so chart can be
		// blank for OCI as long as the URL already has the path.
		if !strings.HasPrefix(src.Repo, "oci://") && src.Chart == "" {
			return metav1.ConditionFalse, "IncompleteHelmSource", "helm source requires chart name for classic repos"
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
	// Index AppInstance objects by spec.templateRef so the reconcile loop can
	// list referencing instances cheaply. Idempotent across replicas because
	// IndexField stores the function in the manager's cache.
	if err := mgr.GetFieldIndexer().IndexField(
		context.Background(),
		&devhubv1alpha1.AppInstance{},
		appInstanceTemplateRefIndex,
		func(obj client.Object) []string {
			inst, ok := obj.(*devhubv1alpha1.AppInstance)
			if !ok || inst.Spec.TemplateRef == "" {
				return nil
			}
			return []string{inst.Spec.TemplateRef}
		},
	); err != nil {
		return fmt.Errorf("index AppInstance.spec.templateRef: %w", err)
	}

	return ctrl.NewControllerManagedBy(mgr).
		Named("apptemplate").
		For(&devhubv1alpha1.AppTemplate{}, builder.WithPredicates(predicate.GenerationChangedPredicate{})).
		// Re-reconcile the AppTemplate(s) whenever a referencing AppInstance is
		// created, deleted, or has its templateRef edited so status.instanceCount
		// tracks reality. A plain EnqueueRequestsFromMapFunc only ever sees the
		// AppInstance's *current* templateRef — so retargeting an instance from
		// template A to B re-reconciles B but never A, leaving A.instanceCount
		// stale-high. The typed UpdateFunc below reads both old and new objects
		// and enqueues both template names so the count is corrected on both.
		Watches(
			&devhubv1alpha1.AppInstance{},
			appInstanceToTemplateHandler(),
		).
		Complete(r)
}

// appInstanceToTemplateHandler maps AppInstance lifecycle events to the
// AppTemplate(s) whose status.instanceCount they affect. Update is special-
// cased: a templateRef edit changes which template owns the instance, so both
// the old and new template names must be re-reconciled.
func appInstanceToTemplateHandler() handler.EventHandler {
	enqueueRef := func(ref string, q workqueue.TypedRateLimitingInterface[reconcile.Request]) {
		if ref == "" {
			return
		}
		q.Add(reconcile.Request{NamespacedName: types.NamespacedName{Name: ref}})
	}
	return handler.Funcs{
		CreateFunc: func(_ context.Context, e event.CreateEvent, q workqueue.TypedRateLimitingInterface[reconcile.Request]) {
			if inst, ok := e.Object.(*devhubv1alpha1.AppInstance); ok {
				enqueueRef(inst.Spec.TemplateRef, q)
			}
		},
		UpdateFunc: func(_ context.Context, e event.UpdateEvent, q workqueue.TypedRateLimitingInterface[reconcile.Request]) {
			oldInst, oldOK := e.ObjectOld.(*devhubv1alpha1.AppInstance)
			newInst, newOK := e.ObjectNew.(*devhubv1alpha1.AppInstance)
			if oldOK {
				enqueueRef(oldInst.Spec.TemplateRef, q)
			}
			// q is a set keyed by Request — adding the same ref twice (when the
			// templateRef is unchanged) collapses to a single reconcile.
			if newOK {
				enqueueRef(newInst.Spec.TemplateRef, q)
			}
		},
		DeleteFunc: func(_ context.Context, e event.DeleteEvent, q workqueue.TypedRateLimitingInterface[reconcile.Request]) {
			if inst, ok := e.Object.(*devhubv1alpha1.AppInstance); ok {
				enqueueRef(inst.Spec.TemplateRef, q)
			}
		},
		GenericFunc: func(_ context.Context, e event.GenericEvent, q workqueue.TypedRateLimitingInterface[reconcile.Request]) {
			if inst, ok := e.Object.(*devhubv1alpha1.AppInstance); ok {
				enqueueRef(inst.Spec.TemplateRef, q)
			}
		},
	}
}
