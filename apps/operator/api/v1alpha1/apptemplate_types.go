// apps/operator/api/v1alpha1/apptemplate_types.go
package v1alpha1

import metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

type AppTemplateSpec struct {
	DisplayName   string            `json:"displayName"`
	Description   string            `json:"description,omitempty"`
	NeedsPassword bool              `json:"needsPassword,omitempty"`
	// Expose declares how this template should be auto-exposed via Gateway API.
	// When set, the AppInstance controller creates an HTTPRoute or TCPRoute.
	// When nil and source is builtin, the preset's default Expose applies.
	Expose *ExposeSpec       `json:"expose,omitempty"`
	Source AppTemplateSource `json:"source"`
}

// ExposeSpec declares auto-exposure for an AppTemplate via Gateway API.
// Exactly one of HttpPort or TcpPort must be set.
// +kubebuilder:validation:XValidation:rule="(has(self.httpPort) && !has(self.tcpPort)) || (!has(self.httpPort) && has(self.tcpPort))",message="exactly one of httpPort or tcpPort must be set"
type ExposeSpec struct {
	// HttpPort is the Service port to route HTTP traffic to.
	HttpPort *int32 `json:"httpPort,omitempty"`
	// TcpPort is the Service port to route TCP traffic to.
	TcpPort *int32 `json:"tcpPort,omitempty"`
	// Path is the optional HTTP path prefix (default "/"). Ignored for TCP.
	Path string `json:"path,omitempty"`
}

type AppTemplateSource struct {
	Builtin  *BuiltinSource  `json:"builtin,omitempty"`
	Fields   *FieldsSource   `json:"fields,omitempty"`
	Helm     *HelmSource     `json:"helm,omitempty"`
	Manifest *ManifestSource `json:"manifest,omitempty"`
}

type BuiltinSource struct {
	// +kubebuilder:validation:Enum=postgres;redis;mongodb;mysql;nats;rabbitmq;elasticsearch;minio
	Preset string `json:"preset"`
}

type FieldsSource struct {
	// +kubebuilder:validation:Required
	Image     string        `json:"image"`
	Ports     []PortSpec    `json:"ports,omitempty"`
	Env       []EnvVarSpec  `json:"env,omitempty"`
	Storage   string        `json:"storage,omitempty"`
	Resources *ResourceSpec `json:"resources,omitempty"`
}

type PortSpec struct {
	Name string `json:"name"`
	Port int32  `json:"port"`
}

type EnvVarSpec struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

type ResourceSpec struct {
	CPU    string `json:"cpu,omitempty"`
	Memory string `json:"memory,omitempty"`
}

type HelmSource struct {
	// +kubebuilder:validation:Required
	Repo string `json:"repo"`
	// +kubebuilder:validation:Required
	Chart   string `json:"chart"`
	Version string `json:"version,omitempty"`
	// Values is a YAML string passed to Helm as --values
	Values string `json:"values,omitempty"`
}

type ManifestSource struct {
	// +kubebuilder:validation:Required
	Inline string `json:"inline"`
}

type AppTemplateStatus struct {
	// +patchMergeKey=type
	// +patchStrategy=merge
	// +listType=map
	// +listMapKey=type
	Conditions []metav1.Condition `json:"conditions,omitempty" patchStrategy:"merge" patchMergeKey:"type"`
}

// AppTemplate is the Schema for the apptemplates API.
// It defines a blueprint for deployable services, supporting builtin presets,
// custom container images (fields), Helm charts, and raw Kubernetes manifests.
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
