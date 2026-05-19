/*
Copyright 2026.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0
*/

package v1alpha1

import metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

// EnvironmentSpec defines the desired state of Environment.
type EnvironmentSpec struct {
	// +kubebuilder:validation:Required
	// +kubebuilder:validation:Format=email
	OwnerEmail string `json:"ownerEmail"`

	// Resources tunes the per-namespace ResourceQuota (env-wide cpu/memory
	// caps) and LimitRange (per-container defaults). All fields optional —
	// unset means the operator's built-in defaults apply. Override only
	// when a team needs more headroom than the defaults provide.
	Resources *EnvironmentResources `json:"resources,omitempty"`
}

// EnvironmentResources are tenant-tunable resource knobs. Each field is a
// K8s quantity string (e.g. "8", "16Gi", "500m"). Values are validated by
// the operator at reconcile time; bad units land in status.conditions
// instead of breaking the reconcile loop.
type EnvironmentResources struct {
	// CPU caps the env-wide sum of container limits.cpu (ResourceQuota's
	// hard.limits.cpu). Default: "8".
	CPU string `json:"cpu,omitempty"`
	// Memory caps the env-wide sum of container limits.memory. Default: "16Gi".
	Memory string `json:"memory,omitempty"`
	// DefaultCPU is applied as both LimitRange default and defaultRequest
	// for any container that doesn't set cpu itself. Pairs with the quota:
	// without a default, charts that ship without cpu fail admission.
	// Default: "500m".
	DefaultCPU string `json:"defaultCpu,omitempty"`
	// DefaultMemory is applied as both LimitRange default and defaultRequest
	// for memory. Default: "512Mi".
	DefaultMemory string `json:"defaultMemory,omitempty"`
}

// EnvironmentStatus defines the observed state of Environment.
type EnvironmentStatus struct {
	// ObservedGeneration reflects the .metadata.generation that the
	// controller last reconciled.
	ObservedGeneration int64 `json:"observedGeneration,omitempty"`

	// +patchMergeKey=type
	// +patchStrategy=merge
	// +listType=map
	// +listMapKey=type
	Conditions    []metav1.Condition `json:"conditions,omitempty" patchStrategy:"merge" patchMergeKey:"type"`
	NamespaceName string             `json:"namespaceName,omitempty"`
	// +kubebuilder:validation:Enum=Provisioning;Ready;Terminating;Failed
	Phase string `json:"phase,omitempty"`
}

// +kubebuilder:object:root=true
// +kubebuilder:subresource:status
// +kubebuilder:resource:scope=Cluster,shortName=env
// +kubebuilder:printcolumn:name="Owner",type=string,JSONPath=`.spec.ownerEmail`
// +kubebuilder:printcolumn:name="Namespace",type=string,JSONPath=`.status.namespaceName`
// +kubebuilder:printcolumn:name="Phase",type=string,JSONPath=`.status.phase`
// +kubebuilder:printcolumn:name="Age",type=date,JSONPath=`.metadata.creationTimestamp`

// Environment is the Schema for the environments API. A tenant in devhub —
// the operator provisions one K8s Namespace + NetworkPolicy + ResourceQuota
// per Environment CR.
type Environment struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`
	Spec              EnvironmentSpec   `json:"spec,omitempty"`
	Status            EnvironmentStatus `json:"status,omitempty"`
}

// +kubebuilder:object:root=true

// EnvironmentList contains a list of Environment.
type EnvironmentList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`
	Items           []Environment `json:"items"`
}

func init() {
	SchemeBuilder.Register(&Environment{}, &EnvironmentList{})
}
