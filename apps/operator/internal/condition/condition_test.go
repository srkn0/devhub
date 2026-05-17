package condition

import (
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func TestSet_FillsObservedGeneration(t *testing.T) {
	var conds []metav1.Condition
	Set(&conds, 7, "Ready", metav1.ConditionTrue, "AllGood", "ok")

	if len(conds) != 1 {
		t.Fatalf("want 1 condition, got %d", len(conds))
	}
	if got := conds[0].ObservedGeneration; got != 7 {
		t.Errorf("ObservedGeneration: want 7, got %d", got)
	}
}

func TestSet_UpdatesExistingCondition(t *testing.T) {
	var conds []metav1.Condition
	Set(&conds, 1, "Ready", metav1.ConditionFalse, "Pending", "still working")
	Set(&conds, 2, "Ready", metav1.ConditionTrue, "AllGood", "ok")

	if len(conds) != 1 {
		t.Fatalf("want 1 condition (replaced), got %d", len(conds))
	}
	if conds[0].Status != metav1.ConditionTrue {
		t.Errorf("Status: want True, got %s", conds[0].Status)
	}
	if conds[0].ObservedGeneration != 2 {
		t.Errorf("ObservedGeneration: want 2, got %d", conds[0].ObservedGeneration)
	}
}

func TestIsTrue(t *testing.T) {
	var conds []metav1.Condition
	Set(&conds, 1, "Ready", metav1.ConditionTrue, "X", "")
	Set(&conds, 1, "Degraded", metav1.ConditionFalse, "Y", "")

	if !IsTrue(conds, "Ready") {
		t.Error("Ready should be True")
	}
	if IsTrue(conds, "Degraded") {
		t.Error("Degraded should not be True")
	}
	if IsTrue(conds, "Missing") {
		t.Error("Missing condition should not be True")
	}
}

func TestGet(t *testing.T) {
	var conds []metav1.Condition
	Set(&conds, 5, "Ready", metav1.ConditionTrue, "AllGood", "ok")

	if c := Get(conds, "Ready"); c == nil || c.ObservedGeneration != 5 {
		t.Errorf("Get: want non-nil with ObservedGeneration=5, got %+v", c)
	}
	if c := Get(conds, "Missing"); c != nil {
		t.Errorf("Get(missing): want nil, got %+v", c)
	}
}
