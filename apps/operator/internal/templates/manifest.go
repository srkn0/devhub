// Package templates provides resource builders for AppTemplate source types.
package templates

import (
	"fmt"
	"io"
	"strings"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/util/yaml"
)

// allowedManifestKinds is the set of Kubernetes kinds a tenant may create via
// the `manifest` AppTemplate source. The list is intentionally narrow:
// anything that can grant privileges, mutate cluster state, or persist outside
// the dev namespace is rejected.
var allowedManifestKinds = map[string]struct{}{
	// Workloads
	"Deployment":  {},
	"StatefulSet": {},
	"DaemonSet":   {},
	"Job":         {},
	"CronJob":     {},
	"Pod":         {},
	// Networking / config
	"Service":               {},
	"ConfigMap":             {},
	"Secret":                {},
	"PersistentVolumeClaim": {},
	"Ingress":               {},
	"HTTPRoute":             {},
	"NetworkPolicy":         {},
	// Autoscaling
	"HorizontalPodAutoscaler": {},
	"PodDisruptionBudget":     {},
}

// forbiddenManifestKinds documents kinds we reject with a clear reason so the
// user understands why their manifest was refused. Anything not in
// allowedManifestKinds is rejected regardless; this map just produces better
// error messages for the common attack-surface kinds.
var forbiddenManifestKinds = map[string]string{
	"Namespace":                      "namespaces are managed by DeveloperEnvironment",
	"ClusterRole":                    "cluster-scoped RBAC is admin-only",
	"ClusterRoleBinding":             "cluster-scoped RBAC is admin-only",
	"Role":                           "RBAC is provisioned by the operator",
	"RoleBinding":                    "RBAC is provisioned by the operator",
	"ServiceAccount":                 "service accounts are provisioned by the operator",
	"CustomResourceDefinition":       "CRDs are cluster-scoped and admin-only",
	"APIService":                     "APIServices are admin-only",
	"MutatingWebhookConfiguration":   "webhooks can intercept cluster traffic and are admin-only",
	"ValidatingWebhookConfiguration": "webhooks can intercept cluster traffic and are admin-only",
	"PriorityClass":                  "priority classes are cluster-scoped and admin-only",
	"StorageClass":                   "storage classes are cluster-scoped and admin-only",
	"PersistentVolume":               "persistent volumes are cluster-scoped and admin-only",
	"VolumeAttachment":               "volume attachments are admin-only",
	"Node":                           "nodes are cluster-scoped and admin-only",
}

// ParseManifestObjects parses a multi-document YAML string into Unstructured
// objects, forcing all objects into the given namespace. It rejects any kind
// not on the allowlist so a tenant cannot deploy privileged or cluster-scoped
// resources via the manifest source.
func ParseManifestObjects(ns, inline string) ([]unstructured.Unstructured, error) {
	decoder := yaml.NewYAMLOrJSONDecoder(strings.NewReader(inline), 4096)
	var objs []unstructured.Unstructured
	for {
		var obj unstructured.Unstructured
		if err := decoder.Decode(&obj); err != nil {
			if err == io.EOF {
				break
			}
			return nil, err
		}
		kind := obj.GetKind()
		if kind == "" {
			continue
		}
		if reason, forbidden := forbiddenManifestKinds[kind]; forbidden {
			return nil, fmt.Errorf("manifest contains forbidden kind %q: %s", kind, reason)
		}
		if _, ok := allowedManifestKinds[kind]; !ok {
			return nil, fmt.Errorf("manifest contains disallowed kind %q", kind)
		}
		// Pin namespace to the AppInstance's. Defense in depth — the operator's
		// ServiceAccount RBAC should already block cross-namespace writes, but
		// the explicit override prevents accidental drift.
		obj.SetNamespace(ns)
		objs = append(objs, obj)
	}
	return objs, nil
}
