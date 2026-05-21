// apps/operator/api/v1alpha1/apptemplate_types.go
package v1alpha1

import metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

// AppTemplateSpec is the desired state of an AppTemplate.
//
// The XValidation rule below enforces the doc-comment contract on
// ExposeSpec.BackendServiceName: helm and manifest sources may create
// multiple Services with arbitrary names, so the operator cannot guess which
// one to route to — backendServiceName must be set explicitly. Builtin and
// custom sources create exactly one Service named after the AppInstance, so
// it stays optional there.
//
// The non-empty check uses size(...) > 0 rather than a comparison against
// an empty-string literal: gofmt rewrites a pair of straight single quotes
// in a comment into a typographic curly quote (U+201D), which is not a
// valid CEL string literal — size() is gofmt-safe and semantically
// identical for a present (non-null) string field.
// +kubebuilder:validation:XValidation:rule="!(has(self.expose) && (has(self.source.helm) || has(self.source.manifest))) || (has(self.expose.backendServiceName) && size(self.expose.backendServiceName) > 0)",message="expose.backendServiceName must be set when source is helm or manifest"
type AppTemplateSpec struct {
	// +kubebuilder:validation:MinLength=1
	DisplayName   string `json:"displayName"`
	Description   string `json:"description,omitempty"`
	NeedsPassword bool   `json:"needsPassword,omitempty"`
	// Expose declares how this template should be auto-exposed externally via
	// Gateway API. Only HTTP services are exposed externally; TCP backing
	// services (postgres, mysql, redis, mongodb) stay ClusterIP-only and are
	// reached from workspaces via in-cluster Service DNS.
	// When nil and source is builtin, the preset's default Expose applies.
	Expose *ExposeSpec       `json:"expose,omitempty"`
	Source AppTemplateSource `json:"source"`
}

// ExposeSpec declares HTTP auto-exposure for an AppTemplate via Gateway API.
type ExposeSpec struct {
	// HttpPort is the Service port to route HTTP traffic to.
	// +kubebuilder:validation:Required
	HttpPort *int32 `json:"httpPort"`
	// Path is the optional HTTP path prefix (default "/").
	Path string `json:"path,omitempty"`
	// BackendServiceName names the Service the HTTPRoute should forward to.
	// For builtin and custom sources, leave empty — the operator creates
	// exactly one Service named after the AppInstance and uses that by
	// default. For helm and manifest sources this MUST be set, because the
	// chart or YAML may create multiple Services with arbitrary names; the
	// API enforces "set when source is helm/manifest" at create time.
	BackendServiceName string `json:"backendServiceName,omitempty"`
}

// AppTemplateSource is a tagged union: exactly one of the four source kinds
// must be set. Enforced at admission via CEL so the controller never has to
// reach the "no source configured" branch from a valid object.
// +kubebuilder:validation:XValidation:rule="(has(self.builtin) ? 1 : 0) + (has(self.custom) ? 1 : 0) + (has(self.helm) ? 1 : 0) + (has(self.manifest) ? 1 : 0) == 1",message="exactly one of builtin, custom, helm, or manifest must be set"
type AppTemplateSource struct {
	Builtin  *BuiltinSource  `json:"builtin,omitempty"`
	Custom   *CustomSource   `json:"custom,omitempty"`
	Helm     *HelmSource     `json:"helm,omitempty"`
	Manifest *ManifestSource `json:"manifest,omitempty"`
}

type BuiltinSource struct {
	// +kubebuilder:validation:Enum=postgres;redis;mongodb;mysql;nats;rabbitmq;elasticsearch;minio
	Preset string `json:"preset"`
}

type CustomSource struct {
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
	// ObservedGeneration reflects the .metadata.generation that the
	// controller last reconciled.
	ObservedGeneration int64 `json:"observedGeneration,omitempty"`

	// InstanceCount is the number of AppInstance resources currently
	// referencing this template (across all namespaces).
	InstanceCount int32 `json:"instanceCount,omitempty"`

	// +patchMergeKey=type
	// +patchStrategy=merge
	// +listType=map
	// +listMapKey=type
	Conditions []metav1.Condition `json:"conditions,omitempty" patchStrategy:"merge" patchMergeKey:"type"`
}

// AppTemplate is the Schema for the apptemplates API.
// It defines a blueprint for deployable services, supporting builtin presets,
// custom container images, Helm charts, and raw Kubernetes manifests.
// +kubebuilder:object:root=true
// +kubebuilder:subresource:status
// +kubebuilder:resource:scope=Cluster,shortName=apptmpl
// +kubebuilder:printcolumn:name="Display",type=string,JSONPath=`.spec.displayName`
// +kubebuilder:printcolumn:name="Preset",type=string,JSONPath=`.spec.source.builtin.preset`
// +kubebuilder:printcolumn:name="Instances",type=integer,JSONPath=`.status.instanceCount`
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
