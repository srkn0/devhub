package controller

import (
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/utils/ptr"
)

// mergeStringMap must be additive: an operator reconcile may not clobber
// bookkeeping keys (deployment.kubernetes.io/revision, ...) that other
// controllers add to owned resources, or every reconcile fights the
// auto-annotation and triggers a write storm.
func TestMergeStringMap(t *testing.T) {
	dst := map[string]string{
		"deployment.kubernetes.io/revision": "7", // server-added
		"app":                               "old",
	}
	out := mergeStringMap(dst, map[string]string{"app": "new", "team": "devhub"})
	if out["deployment.kubernetes.io/revision"] != "7" {
		t.Errorf("server-added key was clobbered: %v", out)
	}
	if out["app"] != "new" {
		t.Errorf("expected app=new, got %q", out["app"])
	}
	if out["team"] != "devhub" {
		t.Errorf("expected team=devhub, got %q", out["team"])
	}

	if got := mergeStringMap(nil, map[string]string{"k": "v"}); got["k"] != "v" {
		t.Errorf("nil dst not allocated: %v", got)
	}
	if got := mergeStringMap(nil, nil); got != nil {
		t.Errorf("expected nil for empty src + nil dst, got %v", got)
	}
}

// copyDesiredInto on a Deployment must preserve server-managed state on the
// existing object while still applying the operator's desired fields.
func TestCopyDesiredInto_DeploymentPreservesServerState(t *testing.T) {
	desired := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{
			Labels:      map[string]string{"app": "x"},
			Annotations: map[string]string{"devhub.srkn.me/managed": "true"},
		},
		Spec: appsv1.DeploymentSpec{
			Replicas: ptr.To[int32](1),
			Template: corev1.PodTemplateSpec{
				Spec: corev1.PodSpec{
					AutomountServiceAccountToken: ptr.To(false),
				},
			},
		},
	}
	// target simulates an existing Deployment the apps controller has touched.
	target := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{
			UID:         "existing",
			Annotations: map[string]string{"deployment.kubernetes.io/revision": "7"},
		},
	}
	if err := copyDesiredInto(desired, target); err != nil {
		t.Fatalf("copyDesiredInto: %v", err)
	}
	if target.Annotations["deployment.kubernetes.io/revision"] != "7" {
		t.Errorf("server revision annotation was clobbered: %v", target.Annotations)
	}
	if target.Annotations["devhub.srkn.me/managed"] != "true" {
		t.Errorf("desired annotation not merged in: %v", target.Annotations)
	}
	// hardenPodSpec sets AutomountServiceAccountToken=false; the field-by-field
	// copy must carry an explicit false through, not drop it.
	got := target.Spec.Template.Spec.AutomountServiceAccountToken
	if got == nil || *got {
		t.Errorf("automountServiceAccountToken=false was not copied (got %v)", got)
	}
}

// On an existing Secret the operator must not overwrite Data — a user or
// another reconciler may have rotated it. On a fresh Secret it must populate.
func TestCopyDesiredInto_SecretDataOnlyOnCreate(t *testing.T) {
	desired := &corev1.Secret{Data: map[string][]byte{"PASSWORD": []byte("new")}}

	existing := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{UID: "abc"}, // UID set ⇒ already created
		Data:       map[string][]byte{"PASSWORD": []byte("rotated")},
	}
	if err := copyDesiredInto(desired, existing); err != nil {
		t.Fatalf("copyDesiredInto (existing): %v", err)
	}
	if string(existing.Data["PASSWORD"]) != "rotated" {
		t.Errorf("existing Secret Data was overwritten: %q", existing.Data["PASSWORD"])
	}

	fresh := &corev1.Secret{} // no UID ⇒ being created
	if err := copyDesiredInto(desired, fresh); err != nil {
		t.Fatalf("copyDesiredInto (fresh): %v", err)
	}
	if string(fresh.Data["PASSWORD"]) != "new" {
		t.Errorf("fresh Secret Data not populated: %q", fresh.Data["PASSWORD"])
	}
}
