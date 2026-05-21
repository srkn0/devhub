package templates

import (
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/utils/ptr"
	"sigs.k8s.io/controller-runtime/pkg/client"
)

// Hardening describes the per-preset defaults applied to the first container
// of a Deployment after the preset builder runs.
//
// We deliberately avoid runAsNonRoot / runAsUser / capability drops here:
// the official upstream images (postgres, mysql, mongo, ...) start as root
// and gosu down to a service user inside their entrypoint. Forcing
// runAsNonRoot would break them. The fields below are the *safe* baseline
// — drop privilege escalation, hint seccomp, set reasonable requests/limits,
// and add a probe so ReadyReplicas means something.
type Hardening struct {
	Resources corev1.ResourceRequirements
	Probe     *corev1.Probe
}

// Predefined resource profiles. Tuned for a shared dev cluster: requests are
// modest so many AppInstances can co-exist, limits cap blast radius.
var (
	smallResources = corev1.ResourceRequirements{
		Requests: corev1.ResourceList{
			corev1.ResourceCPU:    resource.MustParse("50m"),
			corev1.ResourceMemory: resource.MustParse("64Mi"),
		},
		Limits: corev1.ResourceList{
			corev1.ResourceCPU:    resource.MustParse("500m"),
			corev1.ResourceMemory: resource.MustParse("256Mi"),
		},
	}
	mediumResources = corev1.ResourceRequirements{
		Requests: corev1.ResourceList{
			corev1.ResourceCPU:    resource.MustParse("100m"),
			corev1.ResourceMemory: resource.MustParse("256Mi"),
		},
		Limits: corev1.ResourceList{
			corev1.ResourceCPU:    resource.MustParse("1"),
			corev1.ResourceMemory: resource.MustParse("1Gi"),
		},
	}
	largeResources = corev1.ResourceRequirements{
		Requests: corev1.ResourceList{
			corev1.ResourceCPU:    resource.MustParse("250m"),
			corev1.ResourceMemory: resource.MustParse("512Mi"),
		},
		Limits: corev1.ResourceList{
			corev1.ResourceCPU:    resource.MustParse("2"),
			corev1.ResourceMemory: resource.MustParse("2Gi"),
		},
	}
)

func tcpProbe(port int32) *corev1.Probe {
	return &corev1.Probe{
		ProbeHandler: corev1.ProbeHandler{
			TCPSocket: &corev1.TCPSocketAction{Port: intstr.FromInt32(port)},
		},
		InitialDelaySeconds: 10,
		PeriodSeconds:       10,
		TimeoutSeconds:      3,
		FailureThreshold:    3,
	}
}

func httpProbe(port int32, path string) *corev1.Probe {
	return &corev1.Probe{
		ProbeHandler: corev1.ProbeHandler{
			HTTPGet: &corev1.HTTPGetAction{
				Path: path,
				Port: intstr.FromInt32(port),
			},
		},
		InitialDelaySeconds: 15,
		PeriodSeconds:       10,
		TimeoutSeconds:      3,
		FailureThreshold:    3,
	}
}

// presetHardening pins per-preset resource + probe defaults. New presets
// added to builtin.go should be registered here too.
var presetHardening = map[string]Hardening{
	"postgres":      {Resources: mediumResources, Probe: tcpProbe(5432)},
	"mysql":         {Resources: mediumResources, Probe: tcpProbe(3306)},
	"mongodb":       {Resources: mediumResources, Probe: tcpProbe(27017)},
	"redis":         {Resources: smallResources, Probe: tcpProbe(6379)},
	"nats":          {Resources: smallResources, Probe: tcpProbe(4222)},
	"rabbitmq":      {Resources: mediumResources, Probe: tcpProbe(5672)},
	"elasticsearch": {Resources: largeResources, Probe: tcpProbe(9200)},
	"minio":         {Resources: mediumResources, Probe: httpProbe(9000, "/minio/health/ready")},
}

// ApplyPresetHardening walks objs, finds the Deployment(s) belonging to a
// builtin preset, and applies the matching Hardening (resources, probes,
// pod-level seccomp, container-level allowPrivilegeEscalation=false).
func ApplyPresetHardening(objs []client.Object, preset string) {
	h, ok := presetHardening[preset]
	if !ok {
		// Unknown preset: still apply the baseline (security context) so the
		// container isn't fully permissive.
		ApplyBaselineHardening(objs)
		return
	}
	for _, obj := range objs {
		dep, ok := obj.(*appsv1.Deployment)
		if !ok {
			continue
		}
		hardenPodSpec(&dep.Spec.Template.Spec)
		if len(dep.Spec.Template.Spec.Containers) == 0 {
			continue
		}
		c := &dep.Spec.Template.Spec.Containers[0]
		applyResources(c, h.Resources)
		applyProbes(c, h.Probe)
	}
}

// ApplyBaselineHardening applies the safe-everywhere container/pod
// security context AND per-container fallback Resources (small profile)
// for any cpu/memory not already set by the caller.
//
// The Resources fallback is load-bearing for Environment tenants:
// the per-namespace ResourceQuota declares Hard caps on limits.cpu /
// limits.memory, so every container admitted into a tenant namespace must
// have both limits set. Without these defaults a `custom` AppTemplate that
// omits Resources (or only sets CPU) silently fails admission.
//
// applyResources is per-resource-type: a caller that set CPU but not
// memory still gets the memory default filled in.
func ApplyBaselineHardening(objs []client.Object) {
	for _, obj := range objs {
		dep, ok := obj.(*appsv1.Deployment)
		if !ok {
			continue
		}
		hardenPodSpec(&dep.Spec.Template.Spec)
		for i := range dep.Spec.Template.Spec.Containers {
			applyResources(&dep.Spec.Template.Spec.Containers[i], smallResources)
		}
		// InitContainers count against the ResourceQuota's limits.cpu/
		// limits.memory just like regular containers — an initContainer
		// without limits fails pod admission in a tenant namespace, so it
		// needs the same fallback Resources.
		for i := range dep.Spec.Template.Spec.InitContainers {
			applyResources(&dep.Spec.Template.Spec.InitContainers[i], smallResources)
		}
	}
}

// HardenPodSpec is exported for callers outside this package (e.g. the
// workspace controller) that build Deployments without going through
// BuildResources. It applies the same pod- and container-level security
// baseline that ApplyBaselineHardening does on the first container.
func HardenPodSpec(spec *corev1.PodSpec) {
	hardenPodSpec(spec)
}

func hardenPodSpec(spec *corev1.PodSpec) {
	if spec.SecurityContext == nil {
		spec.SecurityContext = &corev1.PodSecurityContext{}
	}
	if spec.SecurityContext.SeccompProfile == nil {
		spec.SecurityContext.SeccompProfile = &corev1.SeccompProfile{
			Type: corev1.SeccompProfileTypeRuntimeDefault,
		}
	}
	// Don't auto-mount the namespace's `default` ServiceAccount token.
	// Operator-built pods (workspaces, custom-source AppInstances) never
	// talk to the apiserver, so the token is just a credential a compromised
	// pod could use to enumerate cluster state. Closes the only meaningful
	// hole left by Calico+kube-proxy letting through TCP to the
	// `kubernetes.default` Service IP (which our NetworkPolicy can't block
	// without Calico-specific GlobalNetworkPolicy plumbing).
	//
	// Helm- and manifest-source pods build their own PodSpec from the chart
	// and bypass this helper — charts that legitimately need apiserver
	// access set automountServiceAccountToken themselves.
	if spec.AutomountServiceAccountToken == nil {
		spec.AutomountServiceAccountToken = ptr.To(false)
	}
	for i := range spec.Containers {
		hardenContainer(&spec.Containers[i])
	}
	for i := range spec.InitContainers {
		hardenContainer(&spec.InitContainers[i])
	}
}

func hardenContainer(c *corev1.Container) {
	if c.SecurityContext == nil {
		c.SecurityContext = &corev1.SecurityContext{}
	}
	if c.SecurityContext.AllowPrivilegeEscalation == nil {
		c.SecurityContext.AllowPrivilegeEscalation = ptr.To(false)
	}
}

// applyResources fills in per-resource-type defaults: any ResourceName
// (cpu, memory, ...) already present on the container is left untouched.
// This preserves explicit user values while ensuring the quota-required
// fields (limits.cpu, limits.memory) are always set.
func applyResources(c *corev1.Container, r corev1.ResourceRequirements) {
	if len(r.Requests) > 0 && c.Resources.Requests == nil {
		c.Resources.Requests = corev1.ResourceList{}
	}
	for k, v := range r.Requests {
		if _, exists := c.Resources.Requests[k]; !exists {
			c.Resources.Requests[k] = v.DeepCopy()
		}
	}
	if len(r.Limits) > 0 && c.Resources.Limits == nil {
		c.Resources.Limits = corev1.ResourceList{}
	}
	for k, v := range r.Limits {
		if _, exists := c.Resources.Limits[k]; !exists {
			c.Resources.Limits[k] = v.DeepCopy()
		}
	}
}

func applyProbes(c *corev1.Container, p *corev1.Probe) {
	if p == nil {
		return
	}
	if c.ReadinessProbe == nil {
		probe := p.DeepCopy()
		c.ReadinessProbe = probe
	}
	if c.LivenessProbe == nil {
		probe := p.DeepCopy()
		// Liveness should be slower + more forgiving than readiness so a
		// momentary stall doesn't restart the pod.
		probe.InitialDelaySeconds = 30
		probe.PeriodSeconds = 30
		probe.FailureThreshold = 5
		c.LivenessProbe = probe
	}
}
