package controller

import (
	"context"
	"fmt"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	logf "sigs.k8s.io/controller-runtime/pkg/log"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	cond "github.com/srkn0/devhub-operator/internal/condition"
	"github.com/srkn0/devhub-operator/internal/templates"
)

// reconcileBuiltin handles AppInstances backed by a builtin preset (postgres,
// redis, etc.). If the preset declares NeedsPassword, a credentials Secret is
// created (or reused) before the workload objects.
func (r *AppInstanceReconciler) reconcileBuiltin(ctx context.Context, instance *devhubv1alpha1.AppInstance, tmpl *devhubv1alpha1.AppTemplate) (ctrl.Result, error) {
	log := logf.FromContext(ctx)
	preset := tmpl.Spec.Source.Builtin.Preset
	log.Info("Provisioning from preset", "name", instance.Name, "preset", preset)

	password, err := r.ensureCredentials(ctx, instance, tmpl, preset)
	if err != nil {
		cond.Set(&instance.Status.Conditions, instance.Generation, devhubv1alpha1.ConditionReady,
			metav1.ConditionFalse, devhubv1alpha1.ReasonCreateFailed,
			fmt.Sprintf("credentials secret: %v", err))
		instance.Status.Phase = "Failed"
		return ctrl.Result{}, err
	}

	objs, err := templates.BuildResources(preset, instance.Namespace, instance.Name, templates.BuildOpts{
		Password:     password,
		Storage:      instance.Spec.Storage,
		EnvOverrides: envOverridesToCore(instance.Spec.EnvOverrides),
	})
	if err != nil {
		log.Error(err, "Failed to build resources", "name", instance.Name, "preset", preset)
		cond.Set(&instance.Status.Conditions, instance.Generation, devhubv1alpha1.ConditionReady,
			metav1.ConditionFalse, devhubv1alpha1.ReasonBuildFailed, err.Error())
		instance.Status.Phase = "Failed"
		return ctrl.Result{}, nil // build errors are terminal; don't retry
	}

	return ctrl.Result{}, r.applyObjects(ctx, instance, objs, func() (bool, error) {
		return r.appInstanceDeploymentReady(ctx, instance.Namespace, instance.Name)
	})
}

// ensureCredentials fetches an existing credentials Secret (so reconciles
// don't rotate the password) or creates a new one. Returns the password the
// caller should bake into the workload's env.
func (r *AppInstanceReconciler) ensureCredentials(
	ctx context.Context,
	instance *devhubv1alpha1.AppInstance,
	tmpl *devhubv1alpha1.AppTemplate,
	preset string,
) (string, error) {
	if !tmpl.Spec.NeedsPassword {
		return "", nil
	}
	secretName := instance.Name + "-credentials"

	existing := &corev1.Secret{}
	err := r.Get(ctx, types.NamespacedName{Name: secretName, Namespace: instance.Namespace}, existing)
	switch {
	case apierrors.IsNotFound(err):
		password, perr := generatePassword(24)
		if perr != nil {
			return "", perr
		}
		newSecret := templates.BuildCredentials(preset, instance.Namespace, instance.Name, password)
		if newSecret == nil {
			// The preset declares NeedsPassword but ships no rich credentials
			// template. We still MUST persist the generated password: without
			// a Secret to read back, every reconcile would generate a fresh
			// password and roll the workload. Build a minimal one-key Secret.
			newSecret = &corev1.Secret{
				ObjectMeta: metav1.ObjectMeta{Name: secretName, Namespace: instance.Namespace},
				Data:       map[string][]byte{"PASSWORD": []byte(password)},
			}
		}
		if serr := ctrl.SetControllerReference(instance, newSecret, r.Scheme); serr != nil {
			return "", serr
		}
		if cerr := r.Create(ctx, newSecret); cerr != nil && !apierrors.IsAlreadyExists(cerr) {
			return "", cerr
		}
		instance.Status.CredentialsSecret = secretName
		return password, nil

	case err != nil:
		return "", err

	default:
		// Re-use the password from the existing Secret. Order doesn't matter;
		// presets only ever store one of these keys.
		for _, k := range passwordKeys {
			if pw, ok := existing.Data[k]; ok {
				instance.Status.CredentialsSecret = secretName
				return string(pw), nil
			}
		}
		instance.Status.CredentialsSecret = secretName
		return "", nil
	}
}

// passwordKeys enumerates env-var keys that builtin presets use to store the
// generated password. Kept in one place so adding a new preset only edits here.
// "PASSWORD" is the key of the minimal fallback Secret ensureCredentials
// writes for a NeedsPassword preset that ships no rich credentials template —
// it must be read back so reconciles don't rotate the password.
var passwordKeys = []string{
	"POSTGRES_PASSWORD",
	"MYSQL_ROOT_PASSWORD",
	"MONGO_INITDB_ROOT_PASSWORD",
	"RABBITMQ_DEFAULT_PASS",
	"MINIO_ROOT_PASSWORD",
	"PASSWORD",
}

// appInstanceDeploymentReady returns whether the AppInstance's owned Deployment
// has at least one Ready replica. Returns (false, nil) when the Deployment
// hasn't been created yet — callers treat that as "not ready", not an error.
func (r *AppInstanceReconciler) appInstanceDeploymentReady(ctx context.Context, namespace, name string) (bool, error) {
	dep := &appsv1.Deployment{}
	if err := r.Get(ctx, client.ObjectKey{Name: name, Namespace: namespace}, dep); err != nil {
		return false, client.IgnoreNotFound(err)
	}
	return dep.Status.ReadyReplicas > 0, nil
}
