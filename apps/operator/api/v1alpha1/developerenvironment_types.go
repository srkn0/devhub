/*
Copyright 2026.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
*/

package v1alpha1

import metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

// DeveloperEnvironmentSpec defines the desired state of DeveloperEnvironment.
type DeveloperEnvironmentSpec struct {
	// +kubebuilder:validation:Required
	// +kubebuilder:validation:Format=email
	OwnerEmail string `json:"ownerEmail"`
}

// DeveloperEnvironmentStatus defines the observed state of DeveloperEnvironment.
type DeveloperEnvironmentStatus struct {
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
// +kubebuilder:resource:scope=Cluster,shortName=devenv
// +kubebuilder:printcolumn:name="Owner",type=string,JSONPath=`.spec.ownerEmail`
// +kubebuilder:printcolumn:name="Namespace",type=string,JSONPath=`.status.namespaceName`
// +kubebuilder:printcolumn:name="Phase",type=string,JSONPath=`.status.phase`
// +kubebuilder:printcolumn:name="Age",type=date,JSONPath=`.metadata.creationTimestamp`

// DeveloperEnvironment is the Schema for the developerenvironments API.
type DeveloperEnvironment struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`
	Spec              DeveloperEnvironmentSpec   `json:"spec,omitempty"`
	Status            DeveloperEnvironmentStatus `json:"status,omitempty"`
}

// +kubebuilder:object:root=true

// DeveloperEnvironmentList contains a list of DeveloperEnvironment.
type DeveloperEnvironmentList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`
	Items           []DeveloperEnvironment `json:"items"`
}

func init() {
	SchemeBuilder.Register(&DeveloperEnvironment{}, &DeveloperEnvironmentList{})
}
