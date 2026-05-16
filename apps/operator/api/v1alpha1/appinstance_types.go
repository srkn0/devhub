// apps/operator/api/v1alpha1/appinstance_types.go
package v1alpha1

import metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

type AppInstanceSpec struct {
	// +kubebuilder:validation:Required
	TemplateRef string `json:"templateRef"`
	// Optional storage override (e.g. "2Gi"). Only applies to presets that use storage.
	Storage string `json:"storage,omitempty"`
}

type AppInstanceStatus struct {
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
	URL string `json:"url,omitempty"`
	// TcpEndpoint is the public host:port for TCP-exposed instances.
	TcpEndpoint string `json:"tcpEndpoint,omitempty"`
	// TcpPort is the Gateway listener port allocated for this instance (TCP routing only).
	TcpPort *int32 `json:"tcpPort,omitempty"`
	// TcpSectionName is the Gateway listener sectionName allocated for this instance.
	TcpSectionName string `json:"tcpSectionName,omitempty"`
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
