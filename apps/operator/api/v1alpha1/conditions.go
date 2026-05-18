// apps/operator/api/v1alpha1/conditions.go
package v1alpha1

// Condition type constants. Use these instead of string literals at every
// SetStatusCondition call site, so a refactor or grep can land cleanly.
//
// Naming follows the SIG convention: the type names the *invariant* that's
// being asserted ("Ready", "RouteReady"), not the path that led there.
const (
	// ConditionReady reports overall reconciliation success: all owned
	// resources are present, healthy, and reflect the current spec.
	ConditionReady = "Ready"

	// ConditionRouteReady reports HTTPRoute provisioning state on resources
	// that opt in to auto-exposure. Distinct from Ready because route
	// failures shouldn't mask deployment readiness.
	ConditionRouteReady = "RouteReady"

	// ConditionTemplateValid reports whether an AppInstance's referenced
	// AppTemplate exists and has a usable source type configured.
	ConditionTemplateValid = "TemplateValid"

	// ConditionNamespaceReady reports DeveloperEnvironment namespace
	// provisioning: namespace exists, NetworkPolicy and ResourceQuota applied.
	ConditionNamespaceReady = "NamespaceReady"
)

// Reason constants for the most common transitions. Each Reason should be a
// CamelCase machine-readable token; the Message is the human-readable detail.
const (
	ReasonReconciling      = "Reconciling"
	ReasonProvisioned      = "Provisioned"
	ReasonDeploymentReady  = "DeploymentReady"
	ReasonHelmDeployed     = "HelmDeployed"
	ReasonHelmFailed       = "HelmFailed"
	ReasonBuildFailed      = "BuildFailed"
	ReasonCreateFailed     = "CreateFailed"
	ReasonTemplateNotFound = "TemplateNotFound"
	ReasonNoSource         = "NoSource"
	ReasonManifestInvalid  = "ManifestInvalid"
	ReasonRoutingDisabled  = "RoutingDisabled"
	ReasonNotExposed       = "NotExposed"
	ReasonRouteReady       = "RouteReady"
)
