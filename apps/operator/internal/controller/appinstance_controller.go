package controller

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"fmt"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	logf "sigs.k8s.io/controller-runtime/pkg/log"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	"github.com/srkn0/devhub-operator/internal/templates"
)

const (
	appInstanceFinalizer     = "appinstance.devhub.srkn.me/finalizer"
	typeAvailableAppInstance = "Available"
	typeDegradedAppInstance  = "Degraded"
)

type AppInstanceReconciler struct {
	client.Client
	Scheme   *runtime.Scheme
	Recorder record.EventRecorder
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

	if len(instance.Status.Conditions) == 0 {
		log.Info("Initialising AppInstance status", "name", instance.Name)
		meta.SetStatusCondition(&instance.Status.Conditions, metav1.Condition{
			Type:    typeAvailableAppInstance,
			Status:  metav1.ConditionUnknown,
			Reason:  "Reconciling",
			Message: "Starting reconciliation",
		})
		instance.Status.Phase = "Provisioning"
		if err := r.Status().Update(ctx, instance); err != nil {
			return ctrl.Result{}, err
		}
		if err := r.Get(ctx, req.NamespacedName, instance); err != nil {
			return ctrl.Result{}, err
		}
	}

	if instance.GetDeletionTimestamp() != nil {
		if controllerutil.ContainsFinalizer(instance, appInstanceFinalizer) {
			log.Info("Deleting AppInstance, removing finalizer", "name", instance.Name)
			instance.Status.Phase = "Terminating"
			_ = r.Status().Update(ctx, instance)
			controllerutil.RemoveFinalizer(instance, appInstanceFinalizer)
			return ctrl.Result{}, r.Update(ctx, instance)
		}
		return ctrl.Result{}, nil
	}

	if !controllerutil.ContainsFinalizer(instance, appInstanceFinalizer) {
		log.Info("Adding finalizer", "name", instance.Name)
		controllerutil.AddFinalizer(instance, appInstanceFinalizer)
		if err := r.Update(ctx, instance); err != nil {
			return ctrl.Result{}, err
		}
	}

	// Fetch referenced AppTemplate
	tmpl := &devhubv1alpha1.AppTemplate{}
	if err := r.Get(ctx, types.NamespacedName{Name: instance.Spec.TemplateRef}, tmpl); err != nil {
		if apierrors.IsNotFound(err) {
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
		return ctrl.Result{}, err
	}

	if tmpl.Spec.Source.Builtin == nil {
		log.Info("AppTemplate has no builtin source", "template", instance.Spec.TemplateRef)
		meta.SetStatusCondition(&instance.Status.Conditions, metav1.Condition{
			Type:    typeAvailableAppInstance,
			Status:  metav1.ConditionFalse,
			Reason:  "UnsupportedSource",
			Message: "Only builtin source type is supported in Slice 2",
		})
		instance.Status.Phase = "Failed"
		return ctrl.Result{}, r.Status().Update(ctx, instance)
	}

	preset := tmpl.Spec.Source.Builtin.Preset
	log.Info("Provisioning from preset", "name", instance.Name, "preset", preset)

	// Get or create credentials secret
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
					return ctrl.Result{}, err
				}
				if err := r.Create(ctx, secret); err != nil && !apierrors.IsAlreadyExists(err) {
					return ctrl.Result{}, err
				}
			}
			instance.Status.CredentialsSecret = secretName
		} else if err != nil {
			return ctrl.Result{}, err
		} else {
			// Secret already exists — read password back for Deployment env consistency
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

	// Build and create/ensure K8s objects
	objs, err := templates.BuildResources(preset, instance.Namespace, instance.Name, templates.BuildOpts{
		Password: password,
		Storage:  instance.Spec.Storage,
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
		return ctrl.Result{}, r.Status().Update(ctx, instance)
	}

	for _, obj := range objs {
		if err := ctrl.SetControllerReference(instance, obj, r.Scheme); err != nil {
			return ctrl.Result{}, err
		}
		if err := r.Create(ctx, obj); err != nil {
			if !apierrors.IsAlreadyExists(err) {
				log.Error(err, "Failed to create resource", "kind", obj.GetObjectKind().GroupVersionKind().Kind, "name", instance.Name)
				meta.SetStatusCondition(&instance.Status.Conditions, metav1.Condition{
					Type:    typeAvailableAppInstance,
					Status:  metav1.ConditionFalse,
					Reason:  "CreateFailed",
					Message: err.Error(),
				})
				instance.Status.Phase = "Failed"
				return ctrl.Result{}, r.Status().Update(ctx, instance)
			}
		} else {
			log.Info("Created resource", "kind", obj.GetObjectKind().GroupVersionKind().Kind, "name", instance.Name)
		}
	}

	// Check Deployment readiness
	deploy := &appsv1.Deployment{}
	if err := r.Get(ctx, types.NamespacedName{Name: instance.Name, Namespace: instance.Namespace}, deploy); err == nil {
		ready := deploy.Status.ReadyReplicas > 0
		instance.Status.Ready = ready
		if ready && instance.Status.Phase != "Ready" {
			log.Info("AppInstance is Ready", "name", instance.Name, "namespace", instance.Namespace)
			instance.Status.Phase = "Ready"
			meta.SetStatusCondition(&instance.Status.Conditions, metav1.Condition{
				Type:    typeAvailableAppInstance,
				Status:  metav1.ConditionTrue,
				Reason:  "DeploymentReady",
				Message: "Deployment is ready",
			})
		} else if !ready {
			instance.Status.Phase = "Provisioning"
		}
	}

	if err := r.Status().Update(ctx, instance); err != nil {
		return ctrl.Result{}, err
	}

	return ctrl.Result{RequeueAfter: 10_000_000_000}, nil // requeue after 10s to pick up Deployment readiness
}

func (r *AppInstanceReconciler) SetupWithManager(mgr ctrl.Manager) error {
	return ctrl.NewControllerManagedBy(mgr).
		For(&devhubv1alpha1.AppInstance{}).
		Owns(&appsv1.Deployment{}).
		Owns(&corev1.Service{}).
		Owns(&corev1.PersistentVolumeClaim{}).
		Owns(&corev1.Secret{}).
		Complete(r)
}

func generatePassword(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return base64.URLEncoding.EncodeToString(b)[:n]
}
