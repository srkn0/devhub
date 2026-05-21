package templates

import (
	"testing"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
)

// HelmSourceHash backs reconcileHelm's skip gate: a stable hash means an
// unchanged Helm source is not re-`helm upgrade`d on every 15s readiness
// requeue, and any content change must produce a different hash so a real
// edit is actually applied.
func TestHelmSourceHash(t *testing.T) {
	base := &devhubv1alpha1.HelmSource{
		Repo:    "https://charts.example.com",
		Chart:   "redis",
		Version: "1.2.3",
		Values:  "replicas: 1",
	}

	firstRun := HelmSourceHash(base)
	secondRun := HelmSourceHash(base)
	if firstRun != secondRun {
		t.Fatal("hash is not deterministic for identical input")
	}

	// Every content-bearing field must move the hash.
	mutations := map[string]*devhubv1alpha1.HelmSource{
		"repo":    {Repo: "https://other.example.com", Chart: "redis", Version: "1.2.3", Values: "replicas: 1"},
		"chart":   {Repo: "https://charts.example.com", Chart: "postgres", Version: "1.2.3", Values: "replicas: 1"},
		"version": {Repo: "https://charts.example.com", Chart: "redis", Version: "1.2.4", Values: "replicas: 1"},
		"values":  {Repo: "https://charts.example.com", Chart: "redis", Version: "1.2.3", Values: "replicas: 2"},
	}
	for field, mutated := range mutations {
		if HelmSourceHash(mutated) == firstRun {
			t.Errorf("changing %s did not change the hash", field)
		}
	}

	// Guard against the classic concatenation collision: the NUL separator
	// means {Repo:"ab",Chart:"c"} and {Repo:"a",Chart:"bc"} must hash apart.
	ab := &devhubv1alpha1.HelmSource{Repo: "ab", Chart: "c"}
	a := &devhubv1alpha1.HelmSource{Repo: "a", Chart: "bc"}
	if HelmSourceHash(ab) == HelmSourceHash(a) {
		t.Error("field-boundary collision: the separator is not effective")
	}
}
