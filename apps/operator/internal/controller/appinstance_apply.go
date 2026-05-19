package controller

import (
	"context"
	"fmt"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/util/retry"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/apiutil"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	logf "sigs.k8s.io/controller-runtime/pkg/log"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	cond "github.com/srkn0/devhub-operator/internal/condition"
)

// applyObjects ensures each desired object is present and reflects the
// caller's spec. Replaces the previous "Create + IgnoreAlreadyExists" loop,
// which silently leaked drift when a user mutated AppTemplate fields.
//
// For each object:
//  1. Build a target stub matching the desired object's name/namespace/GVK.
//  2. controllerutil.CreateOrUpdate fetches existing (if any), runs the
//     mutate-fn (which copies desired Spec/Data over), and Updates iff changed.
//  3. Owner reference is set in the mutate-fn so it lands on both create and
//     update paths.
//
// Cluster-scoped resources (Namespace, ClusterRole, etc.) get no owner ref
// — Kubernetes rejects cross-scope ownership. We look up scope via the
// RESTMapper so we don't have to maintain a hand-rolled allow-list.
func (r *AppInstanceReconciler) applyObjects(
	ctx context.Context,
	instance *devhubv1alpha1.AppInstance,
	objs []client.Object,
	readyFn func() (bool, error),
) error {
	log := logf.FromContext(ctx)

	for _, desired := range objs {
		if err := r.applyOne(ctx, instance, desired); err != nil {
			cond.Set(&instance.Status.Conditions, instance.Generation, devhubv1alpha1.ConditionReady,
				metav1.ConditionFalse, devhubv1alpha1.ReasonCreateFailed, err.Error())
			instance.Status.Phase = "Failed"
			return err
		}
	}

	ready, err := readyFn()
	if err != nil {
		log.Error(err, "readiness check failed")
	}
	instance.Status.Ready = ready
	if ready {
		instance.Status.Phase = "Ready"
		cond.Set(&instance.Status.Conditions, instance.Generation, devhubv1alpha1.ConditionReady,
			metav1.ConditionTrue, devhubv1alpha1.ReasonDeploymentReady, "Deployment is ready")
	} else {
		instance.Status.Phase = "Provisioning"
		cond.Set(&instance.Status.Conditions, instance.Generation, devhubv1alpha1.ConditionReady,
			metav1.ConditionFalse, "DeploymentNotReady", "Workload not yet ready")
	}
	return nil
}

func (r *AppInstanceReconciler) applyOne(ctx context.Context, owner *devhubv1alpha1.AppInstance, desired client.Object) error {
	namespaced, err := r.isNamespaced(desired)
	if err != nil {
		return fmt.Errorf("rest mapping for %T: %w", desired, err)
	}

	// RetryOnConflict for the Get→mutate→Update sequence inside CreateOrUpdate.
	// On a fresh Deployment, the apps controller and replicaset controller bump
	// the resourceVersion within milliseconds of our Create (revision annotation,
	// status conditions, ...), so a concurrent reconcile that GET'd before those
	// writes lands and tries to UPDATE will lose. Each retry pulls a fresh copy.
	return retry.RetryOnConflict(retry.DefaultRetry, func() error {
		// Build a fresh target stub each attempt so the retry's Get repopulates
		// from the latest server state (resourceVersion in particular).
		target, err := newTargetLike(desired)
		if err != nil {
			return err
		}
		target.SetName(desired.GetName())
		target.SetNamespace(desired.GetNamespace())

		_, err = controllerutil.CreateOrUpdate(ctx, r.Client, target, func() error {
			// Copy desired Spec/Data fields over the (possibly existing) target.
			// We can't generically "copy spec" without knowing the concrete type,
			// so each known kind is handled explicitly. Anything else falls back
			// to a wholesale field copy via unstructured conversion.
			if err := copyDesiredInto(desired, target); err != nil {
				return err
			}
			if namespaced {
				return controllerutil.SetControllerReference(owner, target, r.Scheme)
			}
			return nil
		})
		return err
	})
}

// isNamespaced consults the RESTMapper to determine whether the object's GVK
// is namespaced or cluster-scoped. Avoids a hand-maintained allow-list of
// cluster-scoped kinds.
func (r *AppInstanceReconciler) isNamespaced(obj client.Object) (bool, error) {
	gvk, err := apiutil.GVKForObject(obj, r.Scheme)
	if err != nil {
		// Unstructured objects carry their own GVK.
		if u, ok := obj.(*unstructured.Unstructured); ok {
			gvk = u.GroupVersionKind()
		} else {
			return false, err
		}
	}
	mapping, err := r.RESTMapper().RESTMapping(gvk.GroupKind(), gvk.Version)
	if err != nil {
		return false, err
	}
	return mapping.Scope.Name() == meta.RESTScopeNameNamespace, nil
}

// newTargetLike returns a fresh object of the same concrete type as src,
// ready to be passed to CreateOrUpdate as the target.
func newTargetLike(src client.Object) (client.Object, error) {
	switch src.(type) {
	case *appsv1.Deployment:
		return &appsv1.Deployment{}, nil
	case *corev1.Service:
		return &corev1.Service{}, nil
	case *corev1.PersistentVolumeClaim:
		return &corev1.PersistentVolumeClaim{}, nil
	case *corev1.Secret:
		return &corev1.Secret{}, nil
	case *corev1.ConfigMap:
		return &corev1.ConfigMap{}, nil
	case *unstructured.Unstructured:
		u := &unstructured.Unstructured{}
		u.SetGroupVersionKind(src.GetObjectKind().GroupVersionKind())
		return u, nil
	default:
		return nil, fmt.Errorf("applyObjects: unsupported kind %T", src)
	}
}

// mergeStringMap adds/overwrites entries from src into dst, leaving keys not
// present in src untouched. Returns dst (which may be newly allocated if it
// was nil to start). The operator does not own the entire label/annotation
// map on any owned resource — controllers like the Deployment controller
// auto-add bookkeeping (deployment.kubernetes.io/revision, etc.) that we
// must NOT clobber, or every reconcile fights the auto-annotation and the
// resulting drift triggers a reconcile storm.
func mergeStringMap(dst, src map[string]string) map[string]string {
	if len(src) == 0 {
		return dst
	}
	if dst == nil {
		dst = make(map[string]string, len(src))
	}
	for k, v := range src {
		dst[k] = v
	}
	return dst
}

// copyDesiredInto copies the spec-bearing fields from desired into target,
// preserving target's resourceVersion / status that CreateOrUpdate fetched.
// One branch per concrete type; unstructured is handled by full-content copy.
//
// Critical: for Deployments/Pods we do NOT do `t.Spec = d.Spec`. The API
// server fills in many defaults on first Create (Spec.Strategy, ProgressDeadline,
// RevisionHistoryLimit, Pod.DNSPolicy, RestartPolicy, SchedulerName,
// TerminationGracePeriodSeconds, ...). Wholesale replacement clobbers those
// defaults with our zero values, the server re-defaults them on Update, the
// Owns watch fires, we reconcile, repeat — that's a write loop at 60+ rps.
// Same hazard for labels/annotations: we merge additively rather than
// replacing, so server-added bookkeeping stays put.
func copyDesiredInto(desired, target client.Object) error {
	switch d := desired.(type) {
	case *appsv1.Deployment:
		t := target.(*appsv1.Deployment)
		t.Labels = mergeStringMap(t.Labels, d.Labels)
		t.Annotations = mergeStringMap(t.Annotations, d.Annotations)
		if d.Spec.Replicas != nil {
			t.Spec.Replicas = d.Spec.Replicas
		}
		// Selector is immutable post-create; on create d.Spec.Selector lands,
		// on update t.Spec.Selector is already correct so the assignment is a no-op.
		t.Spec.Selector = d.Spec.Selector
		// Pod template — copy only the operator-owned sub-fields.
		t.Spec.Template.ObjectMeta.Labels = mergeStringMap(t.Spec.Template.ObjectMeta.Labels, d.Spec.Template.ObjectMeta.Labels)
		t.Spec.Template.ObjectMeta.Annotations = mergeStringMap(t.Spec.Template.ObjectMeta.Annotations, d.Spec.Template.ObjectMeta.Annotations)
		t.Spec.Template.Spec.Containers = d.Spec.Template.Spec.Containers
		t.Spec.Template.Spec.InitContainers = d.Spec.Template.Spec.InitContainers
		t.Spec.Template.Spec.Volumes = d.Spec.Template.Spec.Volumes
		if d.Spec.Template.Spec.SecurityContext != nil {
			t.Spec.Template.Spec.SecurityContext = d.Spec.Template.Spec.SecurityContext
		}
		if d.Spec.Template.Spec.ServiceAccountName != "" {
			t.Spec.Template.Spec.ServiceAccountName = d.Spec.Template.Spec.ServiceAccountName
		}
		if d.Spec.Template.Spec.NodeSelector != nil {
			t.Spec.Template.Spec.NodeSelector = d.Spec.Template.Spec.NodeSelector
		}
		// Copy AutomountServiceAccountToken when desired sets it explicitly
		// (incl. to false). Without this, hardenPodSpec's `automount=false`
		// gets dropped by the field-by-field copy and pods come up with the
		// SA token mounted anyway.
		if d.Spec.Template.Spec.AutomountServiceAccountToken != nil {
			t.Spec.Template.Spec.AutomountServiceAccountToken = d.Spec.Template.Spec.AutomountServiceAccountToken
		}
	case *corev1.Service:
		t := target.(*corev1.Service)
		t.Labels = mergeStringMap(t.Labels, d.Labels)
		t.Annotations = mergeStringMap(t.Annotations, d.Annotations)
		t.Spec.Selector = d.Spec.Selector
		t.Spec.Ports = d.Spec.Ports
		if d.Spec.Type != "" {
			t.Spec.Type = d.Spec.Type
		}
		// ClusterIP / ClusterIPs are immutable post-create; leave target's alone.
	case *corev1.PersistentVolumeClaim:
		t := target.(*corev1.PersistentVolumeClaim)
		t.Labels = mergeStringMap(t.Labels, d.Labels)
		t.Annotations = mergeStringMap(t.Annotations, d.Annotations)
		// PVC spec is mostly immutable post-create — only set on create.
		if t.UID == "" {
			t.Spec = d.Spec
		}
	case *corev1.Secret:
		t := target.(*corev1.Secret)
		t.Labels = mergeStringMap(t.Labels, d.Labels)
		t.Annotations = mergeStringMap(t.Annotations, d.Annotations)
		t.Type = d.Type
		// Don't overwrite Data on an existing secret — the user (or another
		// reconciler) may have rotated it. Only populate on create.
		if t.UID == "" {
			t.Data = d.Data
			t.StringData = d.StringData
		}
	case *corev1.ConfigMap:
		t := target.(*corev1.ConfigMap)
		t.Labels = mergeStringMap(t.Labels, d.Labels)
		t.Annotations = mergeStringMap(t.Annotations, d.Annotations)
		t.Data = d.Data
		t.BinaryData = d.BinaryData
	case *unstructured.Unstructured:
		t := target.(*unstructured.Unstructured)
		t.SetLabels(mergeStringMap(t.GetLabels(), d.GetLabels()))
		t.SetAnnotations(mergeStringMap(t.GetAnnotations(), d.GetAnnotations()))
		// Wholesale spec / data copy via the unstructured map. Skip
		// metadata and status (target's existing fields are preserved).
		if specVal, found, _ := unstructured.NestedFieldNoCopy(d.Object, "spec"); found {
			if err := unstructured.SetNestedField(t.Object, specVal, "spec"); err != nil {
				return err
			}
		}
		if dataVal, found, _ := unstructured.NestedFieldNoCopy(d.Object, "data"); found {
			if err := unstructured.SetNestedField(t.Object, dataVal, "data"); err != nil {
				return err
			}
		}
	default:
		return fmt.Errorf("copyDesiredInto: unsupported kind %T", desired)
	}
	return nil
}

// Keep the schema import live — apiutil.GVKForObject returns schema.GroupVersionKind.
var _ schema.GroupVersionKind
