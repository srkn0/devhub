// apps/operator/api/v1alpha1/apptemplate_types.go
package v1alpha1

import metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

type AppTemplateSpec struct {
	DisplayName   string            `json:"displayName"`
	Description   string            `json:"description,omitempty"`
	NeedsPassword bool              `json:"needsPassword,omitempty"`
	Source        AppTemplateSource `json:"source"`
}

type AppTemplateSource struct {
	Builtin *BuiltinSource `json:"builtin,omitempty"`
}

type BuiltinSource struct {
	// +kubebuilder:validation:Enum=postgres;redis;mongodb;mysql;nats;rabbitmq;elasticsearch;minio
	Preset string `json:"preset"`
}

type AppTemplateStatus struct {
	// +patchMergeKey=type
	// +patchStrategy=merge
	// +listType=map
	// +listMapKey=type
	Conditions []metav1.Condition `json:"conditions,omitempty" patchStrategy:"merge" patchMergeKey:"type"`
}

// +kubebuilder:object:root=true
// +kubebuilder:subresource:status
// +kubebuilder:resource:scope=Cluster,shortName=apptmpl
// +kubebuilder:printcolumn:name="Display",type=string,JSONPath=`.spec.displayName`
// +kubebuilder:printcolumn:name="Preset",type=string,JSONPath=`.spec.source.builtin.preset`
// +kubebuilder:printcolumn:name="Age",type=date,JSONPath=`.metadata.creationTimestamp`

type AppTemplate struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`
	Spec              AppTemplateSpec   `json:"spec,omitempty"`
	Status            AppTemplateStatus `json:"status,omitempty"`
}

// +kubebuilder:object:root=true

type AppTemplateList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`
	Items           []AppTemplate `json:"items"`
}

func init() {
	SchemeBuilder.Register(&AppTemplate{}, &AppTemplateList{})
}
