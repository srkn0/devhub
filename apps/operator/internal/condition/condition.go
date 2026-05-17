// Package condition centralises metav1.Condition manipulation so every status
// transition consistently records ObservedGeneration. Without that field a
// status condition cannot tell consumers whether it reflects the current spec
// or a stale one — that ambiguity is the most common source of "Ready: True
// but the Deployment is running the old image" bugs.
package condition

import (
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// Set upserts a condition on conditions. ObservedGeneration is auto-filled
// from the supplied generation — pass obj.GetGeneration() at the call site.
// LastTransitionTime is managed by meta.SetStatusCondition (auto-updated only
// when status flips, preserved otherwise).
func Set(conditions *[]metav1.Condition, generation int64, t string, s metav1.ConditionStatus, reason, msg string) {
	meta.SetStatusCondition(conditions, metav1.Condition{
		Type:               t,
		Status:             s,
		Reason:             reason,
		Message:            msg,
		ObservedGeneration: generation,
	})
}

// IsTrue is a thin re-export so callers don't need to import meta directly.
func IsTrue(conditions []metav1.Condition, t string) bool {
	return meta.IsStatusConditionTrue(conditions, t)
}

// Get returns the named condition, or nil if absent.
func Get(conditions []metav1.Condition, t string) *metav1.Condition {
	return meta.FindStatusCondition(conditions, t)
}
