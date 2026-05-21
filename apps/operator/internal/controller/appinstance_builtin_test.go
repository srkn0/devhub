package controller

import (
	"context"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"sigs.k8s.io/controller-runtime/pkg/client/fake"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
)

// TestEnsureCredentials_PersistsAndDoesNotRotate is the regression test for the
// password-rotation loop: a NeedsPassword preset that ships no rich
// BuildCredentials template must still persist its generated password to a
// Secret, otherwise every reconcile generates a fresh one and rolls the
// workload. "redis" is used as the preset because Presets["redis"] exists but
// BuildCredentials("redis", ...) returns nil — exactly the fallback path.
func TestEnsureCredentials_PersistsAndDoesNotRotate(t *testing.T) {
	scheme := runtime.NewScheme()
	if err := corev1.AddToScheme(scheme); err != nil {
		t.Fatalf("corev1 scheme: %v", err)
	}
	if err := devhubv1alpha1.AddToScheme(scheme); err != nil {
		t.Fatalf("devhub scheme: %v", err)
	}

	instance := &devhubv1alpha1.AppInstance{
		ObjectMeta: metav1.ObjectMeta{Name: "cache", Namespace: "devhub-test", UID: "uid-1"},
	}
	tmpl := &devhubv1alpha1.AppTemplate{
		Spec: devhubv1alpha1.AppTemplateSpec{NeedsPassword: true},
	}

	c := fake.NewClientBuilder().WithScheme(scheme).WithObjects(instance).Build()
	r := &AppInstanceReconciler{Client: c, Scheme: scheme}
	ctx := context.Background()

	// First call: no Secret exists yet — a fresh password is generated and the
	// fallback Secret must be created so subsequent reconciles read it back.
	pw1, err := r.ensureCredentials(ctx, instance, tmpl, "redis")
	if err != nil {
		t.Fatalf("first ensureCredentials: %v", err)
	}
	if pw1 == "" {
		t.Fatal("first ensureCredentials returned empty password")
	}

	secret := &corev1.Secret{}
	if err := c.Get(ctx, types.NamespacedName{Name: "cache-credentials", Namespace: "devhub-test"}, secret); err != nil {
		t.Fatalf("expected credentials Secret to be persisted, got: %v", err)
	}
	if got := string(secret.Data["PASSWORD"]); got != pw1 {
		t.Fatalf("Secret PASSWORD key = %q, want %q", got, pw1)
	}

	// Second call: the Secret now exists — the SAME password must come back,
	// proving reconciles no longer rotate it.
	pw2, err := r.ensureCredentials(ctx, instance, tmpl, "redis")
	if err != nil {
		t.Fatalf("second ensureCredentials: %v", err)
	}
	if pw2 != pw1 {
		t.Fatalf("password rotated across reconciles: first=%q second=%q", pw1, pw2)
	}
}
