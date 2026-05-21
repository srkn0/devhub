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
	"Namespace":                      "namespaces are managed by Environment",
	"Ingress":                        "ingresses are not supported; expose HTTP apps via spec.expose or an HTTPRoute (Gateway API)",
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
		// Pod-security check. The tenant namespace's Pod Security Admission
		// 'baseline' label is the real enforcement boundary, but rejecting
		// here too gives the user an immediate, specific error on the
		// AppInstance condition instead of an opaque pod-admission failure
		// that only surfaces once the workload tries to schedule.
		if err := checkPodSecurity(&obj, kind); err != nil {
			return nil, err
		}
		// Pin namespace to the AppInstance's. Defense in depth — the operator's
		// ServiceAccount RBAC should already block cross-namespace writes, but
		// the explicit override prevents accidental drift.
		obj.SetNamespace(ns)
		objs = append(objs, obj)
	}
	return objs, nil
}

// podSpecPath returns the field path to the v1.PodSpec inside an Unstructured
// object of the given kind, or nil if the kind carries no pod template. The
// path differs by kind: bare Pod nests it at spec; the controllers wrap it in
// a pod template at spec.template.spec; CronJob wraps that again in a job
// template.
func podSpecPath(kind string) []string {
	switch kind {
	case "Pod":
		return []string{"spec"}
	case "Deployment", "StatefulSet", "DaemonSet", "Job":
		return []string{"spec", "template", "spec"}
	case "CronJob":
		return []string{"spec", "jobTemplate", "spec", "template", "spec"}
	default:
		return nil
	}
}

// checkPodSecurity rejects a parsed object whose pod spec sets one of the
// privilege-escalation knobs that the namespace's Pod Security Admission
// 'baseline' profile also forbids. It mirrors the baseline profile's threat
// surface — privileged containers, host namespaces, hostPath volumes and
// host ports — so a tenant cannot use the `manifest` source to break out of
// the dev-namespace sandbox. Kinds without a pod template are a no-op.
func checkPodSecurity(obj *unstructured.Unstructured, kind string) error {
	path := podSpecPath(kind)
	if path == nil {
		return nil
	}
	podSpec, found, err := unstructured.NestedMap(obj.Object, path...)
	if err != nil {
		return fmt.Errorf("manifest %s %q: invalid pod spec: %w", kind, obj.GetName(), err)
	}
	if !found || podSpec == nil {
		return nil
	}

	reject := func(reason string) error {
		return fmt.Errorf("manifest %s %q rejected: %s is forbidden by the namespace pod-security baseline", kind, obj.GetName(), reason)
	}

	for _, hostNS := range []string{"hostNetwork", "hostPID", "hostIPC"} {
		if v, ok, _ := unstructured.NestedBool(podSpec, hostNS); ok && v {
			return reject(hostNS)
		}
	}

	// hostPath volumes mount node filesystem paths into the pod — a classic
	// container-escape vector. Any volume carrying a hostPath key is rejected.
	if vols, ok, _ := unstructured.NestedSlice(podSpec, "volumes"); ok {
		for _, raw := range vols {
			vol, isMap := raw.(map[string]any)
			if !isMap {
				continue
			}
			if _, hasHostPath := vol["hostPath"]; hasHostPath {
				return reject("a hostPath volume")
			}
		}
	}

	// Inspect containers, initContainers and ephemeralContainers for host
	// ports and for the two securityContext privilege-escalation knobs.
	for _, field := range []string{"containers", "initContainers", "ephemeralContainers"} {
		ctrs, ok, _ := unstructured.NestedSlice(podSpec, field)
		if !ok {
			continue
		}
		for _, raw := range ctrs {
			ctr, isMap := raw.(map[string]any)
			if !isMap {
				continue
			}
			if ports, ok, _ := unstructured.NestedSlice(ctr, "ports"); ok {
				for _, p := range ports {
					port, isMap := p.(map[string]any)
					if !isMap {
						continue
					}
					if _, hasHostPort := port["hostPort"]; hasHostPort {
						return reject("a container hostPort")
					}
				}
			}
			if v, ok, _ := unstructured.NestedBool(ctr, "securityContext", "privileged"); ok && v {
				return reject("securityContext.privileged")
			}
			if v, ok, _ := unstructured.NestedBool(ctr, "securityContext", "allowPrivilegeEscalation"); ok && v {
				return reject("securityContext.allowPrivilegeEscalation")
			}
		}
	}
	return nil
}
