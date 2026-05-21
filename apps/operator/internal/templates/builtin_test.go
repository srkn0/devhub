package templates

import (
	"strings"
	"testing"
)

// TestBuildResources_BadStorageReturnsError verifies that user-supplied storage
// that isn't a valid Kubernetes quantity produces an error instead of panicking
// the reconcile worker (resource.MustParse panics; ParseQuantity returns err).
func TestBuildResources_BadStorageReturnsError(t *testing.T) {
	_, err := BuildResources("postgres", "ns", "pg", BuildOpts{
		Password: "secret",
		Storage:  "not-a-quantity",
	})
	if err == nil {
		t.Fatal("BuildResources accepted invalid storage quantity; want error")
	}
	if !strings.Contains(err.Error(), "not-a-quantity") {
		t.Errorf("error %q should mention the bad value", err)
	}
}

// TestBuildResources_ValidStorage confirms a well-formed quantity still works.
func TestBuildResources_ValidStorage(t *testing.T) {
	objs, err := BuildResources("postgres", "ns", "pg", BuildOpts{
		Password: "secret",
		Storage:  "2Gi",
	})
	if err != nil {
		t.Fatalf("BuildResources rejected valid storage: %v", err)
	}
	if len(objs) == 0 {
		t.Fatal("BuildResources returned no objects")
	}
}

// TestBuildResources_NoStorageNoPVC confirms presets without storage (redis)
// build cleanly even though pvc() is never called.
func TestBuildResources_NoStorageNoPVC(t *testing.T) {
	if _, err := BuildResources("redis", "ns", "r", BuildOpts{}); err != nil {
		t.Fatalf("BuildResources(redis) failed: %v", err)
	}
}
