package controller

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"fmt"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	logf "sigs.k8s.io/controller-runtime/pkg/log"
	gatewayv1 "sigs.k8s.io/gateway-api/apis/v1"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	"github.com/srkn0/devhub-operator/internal/routing"
	"github.com/srkn0/devhub-operator/internal/templates"
)

const (
	appInstanceFinalizer     = "appinstance.devhub.srkn.me/finalizer"
	typeAvailableAppInstance = "Available"
)

type AppInstanceReconciler struct {
	client.Client
	Scheme     *runtime.Scheme
	Recorder   record.EventRecorder
	RestConfig *rest.Config
	Routing    *routing.Config
}

// +kubebuilder:rbac:groups=devhub.srkn.me,resources=appinstances,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=appinstances/status,verbs=get;update;patch
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=appinstances/finalizers,verbs=update
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=apptemplates,verbs=get;list;watch
// +kubebuilder:rbac:groups=apps,resources=deployments,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=services,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=persistentvolumeclaims,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=secrets,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=events,verbs=create;patch
// +kubebuilder:rbac:groups=gateway.networking.k8s.io,resources=httproutes,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=gateway.networking.k8s.io,resources=httproutes/status,verbs=get

func (r *AppInstanceReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	log := logf.FromContext(ctx)

	instance := &devhubv1alpha1.AppInstance{}
	if err := r.Get(ctx, req.NamespacedName, instance); err != nil {
		if apierrors.IsNotFound(err) {
			return ctrl.Result{}, nil
		}
		return ctrl.Result{}, err
	}

	log.Info("Reconciling AppInstance", "name", instance.Name, "namespace", instance.Namespace, "phase", instance.Status.Phase)

	// Init status on first observation
	if len(instance.Status.Conditions) == 0 {
		log.Info("Initialising AppInstance status", "name", instance.Name)
		meta.SetStatusCondition(&instance.Status.Conditions, metav1.Condition{
			Type:    typeAvailableAppInstance,
			Status:  metav1.ConditionUnknown,
			Reason:  "Reconciling",
			Message: "Starting reconciliation",
		})
		instance.Status.Phase = "Provisioning"
		return ctrl.Result{}, r.Status().Update(ctx, instance)
	}

	// Fetch AppTemplate early — needed for deletion cleanup (Helm)
	tmpl := &devhubv1alpha1.AppTemplate{}
	templateMissing := false
	if err := r.Get(ctx, types.NamespacedName{Name: instance.Spec.TemplateRef}, tmpl); err != nil {
		if apierrors.IsNotFound(err) {
			templateMissing = true
		} else {
			return ctrl.Result{}, err
		}
	}

	// Handle deletion BEFORE the template-missing failure branch — if the
	// AppTemplate was deleted before its instances, we still need to run
	// finalizer cleanup (Helm uninstall in particular) instead of just
	// dropping the finalizer and leaking the release.
	if instance.GetDeletionTimestamp() != nil {
		if controllerutil.ContainsFinalizer(instance, appInstanceFinalizer) {
			log.Info("Deleting AppInstance, running finalizer cleanup", "name", instance.Name, "templateMissing", templateMissing)
			// If the template is gone, we don't know whether this was a Helm
			// source. Try uninstall unconditionally — it's a no-op when no
			// Helm release exists (returns release-not-found which we log
			// and ignore).
			shouldUninstall := templateMissing || tmpl.Spec.Source.Helm != nil
			if shouldUninstall {
				if err := templates.HelmUninstall(r.RestConfig, instance.Namespace, instance.Name); err != nil {
					log.Info("Helm uninstall returned an error (continuing)", "name", instance.Name, "err", err.Error())
				}
			}
			controllerutil.RemoveFinalizer(instance, appInstanceFinalizer)
			return ctrl.Result{}, r.Update(ctx, instance)
		}
		return ctrl.Result{}, nil
	}

	// Not being deleted, but the template is gone — surface the failure and
	// stop. The owned Deployment/Service/PVC are still in place; the user
	// can delete this AppInstance to clean them up.
	if templateMissing {
		log.Info("AppTemplate not found", "template", instance.Spec.TemplateRef)
		meta.SetStatusCondition(&instance.Status.Conditions, metav1.Condition{
			Type:    typeAvailableAppInstance,
			Status:  metav1.ConditionFalse,
			Reason:  "TemplateNotFound",
			Message: fmt.Sprintf("AppTemplate %q not found", instance.Spec.TemplateRef),
		})
		instance.Status.Phase = "Failed"
		return ctrl.Result{}, r.Status().Update(ctx, instance)
	}

	// Add finalizer
	if !controllerutil.ContainsFinalizer(instance, appInstanceFinalizer) {
		log.Info("Adding finalizer", "name", instance.Name)
		controllerutil.AddFinalizer(instance, appInstanceFinalizer)
		if err := r.Update(ctx, instance); err != nil {
			return ctrl.Result{}, err
		}
	}

	// Dispatch to source-type handler
	switch {
	case tmpl.Spec.Source.Builtin != nil:
		if err := r.reconcileBuiltin(ctx, instance, tmpl); err != nil {
			return ctrl.Result{}, err
		}
	case tmpl.Spec.Source.Fields != nil:
		if err := r.reconcileFields(ctx, instance, tmpl); err != nil {
			return ctrl.Result{}, err
		}
	case tmpl.Spec.Source.Helm != nil:
		if err := r.reconcileHelm(ctx, instance, tmpl); err != nil {
			return ctrl.Result{}, err
		}
	case tmpl.Spec.Source.Manifest != nil:
		if err := r.reconcileManifest(ctx, instance, tmpl); err != nil {
			return ctrl.Result{}, err
		}
	default:
		log.Info("AppTemplate has no source type set", "template", instance.Spec.TemplateRef)
		meta.SetStatusCondition(&instance.Status.Conditions, metav1.Condition{
			Type:    typeAvailableAppInstance,
			Status:  metav1.ConditionFalse,
			Reason:  "NoSource",
			Message: "AppTemplate has no source type configured",
		})
		instance.Status.Phase = "Failed"
		return ctrl.Result{}, r.Status().Update(ctx, instance)
	}

	expose := effectiveExpose(tmpl)
	if err := r.reconcileHTTPRoute(ctx, instance, tmpl, expose); err != nil {
		log.Error(err, "HTTPRoute reconciliation failed", "name", instance.Name)
		// Fall through and persist whatever status condition was set so the
		// failure mode is visible via `kubectl describe` rather than only
		// living in operator logs.
		if updateErr := r.Status().Update(ctx, instance); updateErr != nil {
			log.Error(updateErr, "follow-up status update failed", "name", instance.Name)
		}
		return ctrl.Result{}, err
	}
	// reconcileHTTPRoute may have updated either Status.URL or a Status
	// condition (RoutingDisabled / NotExposed / RouteReady). Persist both
	// even when URL is empty so the user can see the reason.
	if err := r.Status().Update(ctx, instance); err != nil {
		return ctrl.Result{}, err
	}

	return ctrl.Result{RequeueAfter: 10_000_000_000}, nil
}

func (r *AppInstanceReconciler) reconcileBuiltin(ctx context.Context, instance *devhubv1alpha1.AppInstance, tmpl *devhubv1alpha1.AppTemplate) error {
	log := logf.FromContext(ctx)
	preset := tmpl.Spec.Source.Builtin.Preset
	log.Info("Provisioning from preset", "name", instance.Name, "preset", preset)

	var password string
	if tmpl.Spec.NeedsPassword {
		secretName := instance.Name + "-credentials"
		existing := &corev1.Secret{}
		err := r.Get(ctx, types.NamespacedName{Name: secretName, Namespace: instance.Namespace}, existing)
		if apierrors.IsNotFound(err) {
			log.Info("Creating credentials secret", "secret", secretName)
			password = generatePassword(24)
			secret := templates.BuildCredentials(preset, instance.Namespace, instance.Name, password)
			if secret != nil {
				if err := ctrl.SetControllerReference(instance, secret, r.Scheme); err != nil {
					return err
				}
				if err := r.Create(ctx, secret); err != nil && !apierrors.IsAlreadyExists(err) {
					return err
				}
			}
			instance.Status.CredentialsSecret = secretName
		} else if err != nil {
			return err
		} else {
			passwordKeys := []string{
				"POSTGRES_PASSWORD", "MYSQL_ROOT_PASSWORD",
				"MONGO_INITDB_ROOT_PASSWORD", "RABBITMQ_DEFAULT_PASS", "MINIO_ROOT_PASSWORD",
			}
			for _, k := range passwordKeys {
				if pw, ok := existing.Data[k]; ok {
					password = string(pw)
					break
				}
			}
			instance.Status.CredentialsSecret = secretName
		}
	}

	objs, err := templates.BuildResources(preset, instance.Namespace, instance.Name, templates.BuildOpts{
		Password:     password,
		Storage:      instance.Spec.Storage,
		EnvOverrides: envOverridesToCore(instance.Spec.EnvOverrides),
	})
	if err != nil {
		log.Error(err, "Failed to build resources", "name", instance.Name, "preset", preset)
		meta.SetStatusCondition(&instance.Status.Conditions, metav1.Condition{
			Type:    typeAvailableAppInstance,
			Status:  metav1.ConditionFalse,
			Reason:  "BuildFailed",
			Message: err.Error(),
		})
		instance.Status.Phase = "Failed"
		return r.Status().Update(ctx, instance)
	}

	return r.applyObjects(ctx, instance, objs, func() (bool, error) {
		return r.deploymentReady(ctx, instance)
	})
}

func (r *AppInstanceReconciler) reconcileFields(ctx context.Context, instance *devhubv1alpha1.AppInstance, tmpl *devhubv1alpha1.AppTemplate) error {
	log := logf.FromContext(ctx)
	log.Info("Provisioning from fields source", "name", instance.Name)

	src := tmpl.Spec.Source.Fields
	if instance.Spec.Storage != "" {
		src = src.DeepCopy()
		src.Storage = instance.Spec.Storage
	}

	objs, err := templates.BuildFieldsResources(instance.Namespace, instance.Name, src, envOverridesToCore(instance.Spec.EnvOverrides))
	if err != nil {
		log.Error(err, "Failed to build fields resources", "name", instance.Name)
		meta.SetStatusCondition(&instance.Status.Conditions, metav1.Condition{
			Type:    typeAvailableAppInstance,
			Status:  metav1.ConditionFalse,
			Reason:  "BuildFailed",
			Message: err.Error(),
		})
		instance.Status.Phase = "Failed"
		return r.Status().Update(ctx, instance)
	}
	return r.applyObjects(ctx, instance, objs, func() (bool, error) {
		return r.deploymentReady(ctx, instance)
	})
}

func (r *AppInstanceReconciler) reconcileHelm(ctx context.Context, instance *devhubv1alpha1.AppInstance, tmpl *devhubv1alpha1.AppTemplate) error {
	log := logf.FromContext(ctx)
	log.Info("Provisioning from Helm source", "name", instance.Name, "chart", tmpl.Spec.Source.Helm.Chart)

	if err := templates.HelmInstallOrUpgrade(r.RestConfig, instance.Namespace, instance.Name, tmpl.Spec.Source.Helm); err != nil {
		log.Error(err, "Helm install/upgrade failed", "name", instance.Name)
		meta.SetStatusCondition(&instance.Status.Conditions, metav1.Condition{
			Type:    typeAvailableAppInstance,
			Status:  metav1.ConditionFalse,
			Reason:  "HelmFailed",
			Message: err.Error(),
		})
		instance.Status.Phase = "Failed"
		return r.Status().Update(ctx, instance)
	}

	ready, err := templates.HelmReleaseReady(r.RestConfig, instance.Namespace, instance.Name)
	if err != nil {
		log.Error(err, "Helm status check failed", "name", instance.Name)
	}
	if ready && instance.Status.Phase != "Ready" {
		log.Info("AppInstance (Helm) is Ready", "name", instance.Name)
		instance.Status.Phase = "Ready"
		instance.Status.Ready = true
		meta.SetStatusCondition(&instance.Status.Conditions, metav1.Condition{
			Type:    typeAvailableAppInstance,
			Status:  metav1.ConditionTrue,
			Reason:  "HelmDeployed",
			Message: "Helm release is deployed",
		})
	} else if !ready {
		instance.Status.Phase = "Provisioning"
	}
	return r.Status().Update(ctx, instance)
}

func (r *AppInstanceReconciler) reconcileManifest(ctx context.Context, instance *devhubv1alpha1.AppInstance, tmpl *devhubv1alpha1.AppTemplate) error {
	log := logf.FromContext(ctx)
	log.Info("Provisioning from manifest source", "name", instance.Name)

	objs, err := templates.ParseManifestObjects(instance.Namespace, tmpl.Spec.Source.Manifest.Inline)
	if err != nil {
		log.Error(err, "Manifest parse failed", "name", instance.Name)
		meta.SetStatusCondition(&instance.Status.Conditions, metav1.Condition{
			Type:    typeAvailableAppInstance,
			Status:  metav1.ConditionFalse,
			Reason:  "ManifestInvalid",
			Message: err.Error(),
		})
		instance.Status.Phase = "Failed"
		return r.Status().Update(ctx, instance)
	}

	clientObjs := make([]client.Object, len(objs))
	for i := range objs {
		clientObjs[i] = &objs[i]
	}

	return r.applyObjects(ctx, instance, clientObjs, func() (bool, error) {
		return true, nil
	})
}

func (r *AppInstanceReconciler) applyObjects(
	ctx context.Context,
	instance *devhubv1alpha1.AppInstance,
	objs []client.Object,
	readyFn func() (bool, error),
) error {
	log := logf.FromContext(ctx)

	for _, obj := range objs {
		if err := ctrl.SetControllerReference(instance, obj, r.Scheme); err != nil {
			log.Info("Skipping owner reference (may be cluster-scoped)", "kind", fmt.Sprintf("%T", obj))
		}
		kind := fmt.Sprintf("%T", obj)
		if err := r.Create(ctx, obj); err != nil {
			if !apierrors.IsAlreadyExists(err) {
				log.Error(err, "Failed to create resource", "kind", kind, "name", instance.Name)
				meta.SetStatusCondition(&instance.Status.Conditions, metav1.Condition{
					Type:    typeAvailableAppInstance,
					Status:  metav1.ConditionFalse,
					Reason:  "CreateFailed",
					Message: err.Error(),
				})
				instance.Status.Phase = "Failed"
				return r.Status().Update(ctx, instance)
			}
		} else {
			log.Info("Created resource", "kind", kind, "name", instance.Name)
		}
	}

	ready, err := readyFn()
	if err != nil {
		log.Error(err, "Readiness check failed", "name", instance.Name)
	}
	if ready && instance.Status.Phase != "Ready" {
		log.Info("AppInstance is Ready", "name", instance.Name, "namespace", instance.Namespace)
		instance.Status.Phase = "Ready"
		instance.Status.Ready = true
		meta.SetStatusCondition(&instance.Status.Conditions, metav1.Condition{
			Type:    typeAvailableAppInstance,
			Status:  metav1.ConditionTrue,
			Reason:  "DeploymentReady",
			Message: "Deployment is ready",
		})
	} else if !ready {
		instance.Status.Phase = "Provisioning"
	}

	return r.Status().Update(ctx, instance)
}

func (r *AppInstanceReconciler) deploymentReady(ctx context.Context, instance *devhubv1alpha1.AppInstance) (bool, error) {
	deploy := &appsv1.Deployment{}
	if err := r.Get(ctx, types.NamespacedName{Name: instance.Name, Namespace: instance.Namespace}, deploy); err != nil {
		if apierrors.IsNotFound(err) {
			return false, nil
		}
		return false, err
	}
	return deploy.Status.ReadyReplicas > 0, nil
}

func (r *AppInstanceReconciler) SetupWithManager(mgr ctrl.Manager) error {
	b := ctrl.NewControllerManagedBy(mgr).
		For(&devhubv1alpha1.AppInstance{}).
		Owns(&appsv1.Deployment{}).
		Owns(&corev1.Service{}).
		Owns(&corev1.PersistentVolumeClaim{}).
		Owns(&corev1.Secret{})
	if r.Routing != nil {
		b = b.Owns(&gatewayv1.HTTPRoute{})
	}
	return b.Complete(r)
}

func envOverridesToCore(in []devhubv1alpha1.EnvVarSpec) []corev1.EnvVar {
	if len(in) == 0 {
		return nil
	}
	out := make([]corev1.EnvVar, 0, len(in))
	for _, e := range in {
		out = append(out, corev1.EnvVar{Name: e.Name, Value: e.Value})
	}
	return out
}

// pwAlphabet excludes look-alikes (0/O/o, 1/l/I) and characters that need
// URL-escaping in connection strings (/, +, :, @, %, &, ?, #, etc.).
const pwAlphabet = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"

func generatePassword(n int) string {
	if n <= 0 {
		return ""
	}
	out := make([]byte, n)
	// Read 4 random bytes per output char and reduce modulo |alphabet|. The
	// bias for an alphabet of 55 vs. 2^32 is ≈ 1.3e-8 per character — far
	// below anything that affects entropy in practice.
	buf := make([]byte, n*4)
	if _, err := rand.Read(buf); err != nil {
		// crypto/rand failing is fatal for the program; the password would
		// otherwise be predictable. Panic so the reconciler surfaces it.
		panic(fmt.Errorf("crypto/rand: %w", err))
	}
	for i := range n {
		idx := binary.BigEndian.Uint32(buf[i*4:(i+1)*4]) % uint32(len(pwAlphabet))
		out[i] = pwAlphabet[idx]
	}
	return string(out)
}

// compile-time assertion: unstructured.Unstructured implements client.Object
var _ client.Object = (*unstructured.Unstructured)(nil)

