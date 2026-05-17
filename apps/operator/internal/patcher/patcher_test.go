package patcher

import (
	"context"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/fake"
)

// Tests use Pod (and its Status.Phase) as the stand-in object — Pod is in the
// default scheme, has a real status subresource, and its Phase is a single
// scalar that's easy to flip without dragging unrelated dependencies in.
//
// WithStatusSubresource(&Pod{}) is required so Status().Patch routes to the
// /status path; without it, the fake client refuses the call.

func newFakeClient(t *testing.T, objs ...client.Object) client.Client {
	t.Helper()
	scheme := runtime.NewScheme()
	if err := corev1.AddToScheme(scheme); err != nil {
		t.Fatalf("scheme: %v", err)
	}
	return fake.NewClientBuilder().
		WithScheme(scheme).
		WithStatusSubresource(&corev1.Pod{}).
		WithObjects(objs...).
		Build()
}

func TestDeferStatus_NoOpOnEqual(t *testing.T) {
	ctx := context.Background()
	pod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: "foo", Namespace: "default"},
		Status:     corev1.PodStatus{Phase: corev1.PodPending},
	}
	c := newFakeClient(t, pod)

	fetched := &corev1.Pod{}
	if err := c.Get(ctx, client.ObjectKey{Namespace: "default", Name: "foo"}, fetched); err != nil {
		t.Fatalf("get: %v", err)
	}
	rvBefore := fetched.ResourceVersion

	orig := fetched.DeepCopy()
	DeferStatus(ctx, c, fetched, orig)() // no mutation → expect no patch

	after := &corev1.Pod{}
	if err := c.Get(ctx, client.ObjectKey{Namespace: "default", Name: "foo"}, after); err != nil {
		t.Fatalf("get after: %v", err)
	}
	if after.ResourceVersion != rvBefore {
		t.Errorf("expected no-op (rv unchanged), got %s → %s", rvBefore, after.ResourceVersion)
	}
}

func TestDeferStatus_PatchesOnStatusChange(t *testing.T) {
	ctx := context.Background()
	pod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: "foo", Namespace: "default"},
		Status:     corev1.PodStatus{Phase: corev1.PodPending},
	}
	c := newFakeClient(t, pod)

	fetched := &corev1.Pod{}
	if err := c.Get(ctx, client.ObjectKey{Namespace: "default", Name: "foo"}, fetched); err != nil {
		t.Fatalf("get: %v", err)
	}

	orig := fetched.DeepCopy()
	fetched.Status.Phase = corev1.PodRunning
	DeferStatus(ctx, c, fetched, orig)()

	after := &corev1.Pod{}
	if err := c.Get(ctx, client.ObjectKey{Namespace: "default", Name: "foo"}, after); err != nil {
		t.Fatalf("get after: %v", err)
	}
	if after.Status.Phase != corev1.PodRunning {
		t.Errorf("expected Phase=Running after patch, got %s", after.Status.Phase)
	}
}

func TestDeferStatus_IgnoresSpecChanges(t *testing.T) {
	// Status().Patch must NOT carry spec changes. We mutate spec along with
	// status; only the status mutation should land.
	ctx := context.Background()
	pod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: "foo", Namespace: "default"},
		Spec:       corev1.PodSpec{Hostname: "before"},
		Status:     corev1.PodStatus{Phase: corev1.PodPending},
	}
	c := newFakeClient(t, pod)

	fetched := &corev1.Pod{}
	if err := c.Get(ctx, client.ObjectKey{Namespace: "default", Name: "foo"}, fetched); err != nil {
		t.Fatalf("get: %v", err)
	}

	orig := fetched.DeepCopy()
	fetched.Spec.Hostname = "after" // spec mutation — should be ignored by Status().Patch
	fetched.Status.Phase = corev1.PodRunning
	DeferStatus(ctx, c, fetched, orig)()

	after := &corev1.Pod{}
	if err := c.Get(ctx, client.ObjectKey{Namespace: "default", Name: "foo"}, after); err != nil {
		t.Fatalf("get after: %v", err)
	}
	if after.Spec.Hostname != "before" {
		t.Errorf("Status().Patch leaked into spec: hostname %q (expected %q)", after.Spec.Hostname, "before")
	}
	if after.Status.Phase != corev1.PodRunning {
		t.Errorf("status patch didn't land: phase %s", after.Status.Phase)
	}
}
