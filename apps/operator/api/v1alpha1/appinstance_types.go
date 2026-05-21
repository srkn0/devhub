// apps/operator/api/v1alpha1/appinstance_types.go
package v1alpha1

import metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

type AppInstanceSpec struct {
	// +kubebuilder:validation:Required
	TemplateRef string `json:"templateRef"`
	// Optional storage override (e.g. "2Gi"). Only applies to presets that use storage.
	// Must be a valid Kubernetes resource.Quantity (e.g. "1Gi", "500Mi").
	// +kubebuilder:validation:Pattern=`^[0-9]+(\.[0-9]+)?(m|Mi|Gi|Ki|M|G|K|Ti|T|P|Pi|E|Ei)?$`
	Storage string `json:"storage,omitempty"`
	// EnvOverrides are merged on top of the template's container env vars. Names
	// matching an existing preset/template var replace its value; new names are appended.
	EnvOverrides []EnvVarSpec `json:"envOverrides,omitempty"`
}

type AppInstanceStatus struct {
	// ObservedGeneration reflects the .metadata.generation that the
	// controller last reconciled.
	ObservedGeneration int64 `json:"observedGeneration,omitempty"`

	// +patchMergeKey=type
	// +patchStrategy=merge
	// +listType=map
	// +listMapKey=type
	Conditions        []metav1.Condition `json:"conditions,omitempty" patchStrategy:"merge" patchMergeKey:"type"`
	Ready             bool               `json:"ready,omitempty"`
	CredentialsSecret string             `json:"credentialsSecret,omitempty"`
	// +kubebuilder:validation:Enum=Provisioning;Ready;Terminating;Failed
	Phase string `json:"phase,omitempty"`
	// URL is the public URL for HTTP-exposed instances (populated once the HTTPRoute is created).
	// TCP backing services (postgres, mysql, redis, mongodb) are intentionally not exposed
	// externally — workspaces reach them in-cluster via Service DNS.
	URL string `json:"url,omitempty"`
}

// +kubebuilder:object:root=true
// +kubebuilder:subresource:status
// +kubebuilder:resource:scope=Namespaced,shortName=appinst
// +kubebuilder:printcolumn:name="Template",type=string,JSONPath=`.spec.templateRef`
// +kubebuilder:printcolumn:name="Phase",type=string,JSONPath=`.status.phase`
// +kubebuilder:printcolumn:name="Ready",type=boolean,JSONPath=`.status.ready`
// +kubebuilder:printcolumn:name="Age",type=date,JSONPath=`.metadata.creationTimestamp`

type AppInstance struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`
	Spec              AppInstanceSpec   `json:"spec,omitempty"`
	Status            AppInstanceStatus `json:"status,omitempty"`
}

// +kubebuilder:object:root=true

type AppInstanceList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`
	Items           []AppInstance `json:"items"`
}

func init() {
	SchemeBuilder.Register(&AppInstance{}, &AppInstanceList{})
}
