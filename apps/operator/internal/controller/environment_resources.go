package controller

import (
	"context"
	"fmt"

	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/intstr"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
)

const (
	envNetworkPolicyName = "devhub-env-policy"
	envResourceQuotaName = "devhub-env-quota"
	envLimitRangeName    = "devhub-env-defaults"

	// envLabel marks every object the EnvironmentReconciler manages with the
	// owning Environment's name. The Namespace carries it (set in
	// reconcileNamespace); the NetworkPolicy/ResourceQuota carry it too so a
	// label-based Watches() in SetupWithManager can map a direct deletion of
	// one of those objects back to its Environment for healing — they live
	// inside the owned Namespace, so cross-namespace OwnerReferences (which
	// drive the usual Owns() watch) are not an option.
	envLabel = "devhub.srkn.me/environment"

	// Default quota caps. Hard-coded for now; promote to
	// EnvironmentSpec.Limits when the operator gains tenancy.
	envQuotaCPU     = "8"
	envQuotaMemory  = "16Gi"
	envQuotaStorage = "100Gi"
	envQuotaPods    = "30"

	// LimitRange defaults applied to every container that doesn't set its
	// own resources. Pairs with the ResourceQuota above — quota demands
	// limits.cpu/limits.memory on every pod, so a Helm chart that ships
	// without resources would otherwise fail admission. These numbers
	// match templates.smallResources in internal/templates/defaults.go so
	// custom-source workloads and chart workloads get the same defaults.
	envDefaultLimitCPU    = "500m"
	envDefaultLimitMemory = "512Mi"
)

// reconcileNamespace ensures the dev-environment Namespace exists and carries
// the standard label set. The Environment is the controller owner so
// deleting the CR cascade-GCs the Namespace (and everything in it).
func (r *EnvironmentReconciler) reconcileNamespace(ctx context.Context, env *devhubv1alpha1.Environment, nsName string) error {
	ns := &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: nsName}}
	_, err := controllerutil.CreateOrUpdate(ctx, r.Client, ns, func() error {
		if ns.Labels == nil {
			ns.Labels = map[string]string{}
		}
		ns.Labels["app.kubernetes.io/managed-by"] = "devhub-operator"
		ns.Labels[envLabel] = env.Name
		ns.Labels["devhub.srkn.me/dev-namespace"] = "true"

		// Pod Security Admission — the primary backstop against privileged
		// workloads landing in a tenant namespace (e.g. via the `manifest`
		// AppTemplate source, which the API server gates here regardless of
		// what the operator's own field-level checks allow). 'baseline' is
		// deliberate, not 'restricted': baseline blocks the actual threat
		// surface (privileged, hostNetwork/PID/IPC, hostPath, host ports)
		// while still admitting the operator's own builtin/helm workloads,
		// which do not all satisfy 'restricted' (e.g. seccomp/runAsNonRoot
		// not universally set by upstream charts). 'warn: restricted' keeps
		// the stricter profile visible as advisory warnings without
		// rejecting anything. Applied every reconcile so it survives drift.
		ns.Labels["pod-security.kubernetes.io/enforce"] = "baseline"
		ns.Labels["pod-security.kubernetes.io/enforce-version"] = "latest"
		ns.Labels["pod-security.kubernetes.io/warn"] = "restricted"
		ns.Labels["pod-security.kubernetes.io/warn-version"] = "latest"

		if ns.Annotations == nil {
			ns.Annotations = map[string]string{}
		}
		// '@' is not a valid label-value rune, so the owner email rides on
		// an annotation rather than a label.
		ns.Annotations["devhub.srkn.me/owner-email"] = env.Spec.OwnerEmail

		return ctrl.SetControllerReference(env, ns, r.Scheme)
	})
	return err
}

// reconcileNetworkPolicy creates the egress policy for the env namespace.
//
// Trust shape: maximum restriction that still lets developers do useful
// work. From inside a workspace pod you can:
//
//   - resolve any cluster DNS name (UDP/TCP 53 to anywhere — needed for
//     `psql -h postgres.devhub-other.svc.cluster.local` to even return
//     an IP; CoreDNS sees the query, the answer comes back)
//   - reach pods in YOUR OWN env namespace (workspace ↔ sibling AppInstance)
//   - reach the public internet on any port (git clone, apt update,
//     pip install — anything routable on the open net)
//
// Everything else is denied by absence of a matching rule:
//
//   - cross-namespace pod/Service traffic (other tenants stay unreachable
//     — DNS resolves their Service IPs but TCP connections time out)
//   - the apiserver (a ClusterIP service inside the cluster CIDR)
//   - cloud metadata IPs (169.254.169.254 etc. — credential-theft risk)
//   - the NodeLocal DNSCache on any port other than 53
//
// Encoded as "allow DNS, allow same-namespace pods, allow 0.0.0.0/0
// minus RFC1918 minus 169.254/16" — the RFC1918 carve-out is what gives
// the tight cross-namespace isolation since every common cluster install
// uses RFC1918 for pod + service CIDR. Ingress is unrestricted so kubelet
// probes and the Gateway/Ingress controllers can reach pods directly.
//
// Earlier revisions tried "allow only TCP 443 + DNS to kube-system pods".
// 443-only broke git-over-SSH and HTTP package mirrors; the kube-system
// selector missed NodeLocal DNSCache (link-local, host network — pod-
// network selectors don't match it).
func (r *EnvironmentReconciler) reconcileNetworkPolicy(ctx context.Context, env *devhubv1alpha1.Environment, nsName string) error {
	tcp := corev1.ProtocolTCP
	udp := corev1.ProtocolUDP
	port53TCP := intstr.FromInt32(53)
	port53UDP := intstr.FromInt32(53)

	np := &networkingv1.NetworkPolicy{
		ObjectMeta: metav1.ObjectMeta{Name: envNetworkPolicyName, Namespace: nsName},
	}
	_, err := controllerutil.CreateOrUpdate(ctx, r.Client, np, func() error {
		if np.Labels == nil {
			np.Labels = map[string]string{}
		}
		np.Labels["app.kubernetes.io/managed-by"] = "devhub-operator"
		// Carry the owning Environment so the label-based Watches() heals a
		// direct deletion of this NetworkPolicy.
		np.Labels[envLabel] = env.Name
		np.Spec = networkingv1.NetworkPolicySpec{
			PodSelector: metav1.LabelSelector{},
			PolicyTypes: []networkingv1.PolicyType{networkingv1.PolicyTypeEgress},
			Egress: []networkingv1.NetworkPolicyEgressRule{
				// DNS port 53 to anywhere. Works for in-cluster CoreDNS
				// (cluster-CIDR service IP), NodeLocal DNSCache (link-local
				// IP via host network — pod selectors don't match it), and
				// external resolvers. Resolution is allowed for ANY name,
				// including cross-namespace services; actual TCP to those
				// resolved Service IPs is denied by the public-internet
				// rule's RFC1918 except below.
				{
					Ports: []networkingv1.NetworkPolicyPort{
						{Protocol: &udp, Port: &port53UDP},
						{Protocol: &tcp, Port: &port53TCP},
					},
				},
				// Same-namespace pod-to-pod (workspace ↔ AppInstance).
				{To: []networkingv1.NetworkPolicyPeer{{PodSelector: &metav1.LabelSelector{}}}},
				// Public internet: everything routable that isn't cluster-
				// internal (RFC1918 — covers pod + service CIDR on every
				// common install) or link-local (covers cloud metadata IPs
				// + NodeLocal DNSCache on non-DNS ports). This is what
				// blocks cross-namespace Service IPs, the apiserver, and
				// the IMDS, while leaving the open internet reachable.
				{
					To: []networkingv1.NetworkPolicyPeer{{
						IPBlock: &networkingv1.IPBlock{
							CIDR: "0.0.0.0/0",
							Except: []string{
								"10.0.0.0/8",
								"172.16.0.0/12",
								"192.168.0.0/16",
								"169.254.0.0/16",
							},
						},
					}},
				},
			},
		}
		return nil
	})
	return err
}

// effectiveResources returns the spec values folded over the operator
// defaults. Unset fields on the Environment fall through to the constants.
// Returning a *EnvironmentResources lets callers treat both knobs symmetrically.
func effectiveResources(env *devhubv1alpha1.Environment) devhubv1alpha1.EnvironmentResources {
	out := devhubv1alpha1.EnvironmentResources{
		CPU:           envQuotaCPU,
		Memory:        envQuotaMemory,
		DefaultCPU:    envDefaultLimitCPU,
		DefaultMemory: envDefaultLimitMemory,
	}
	if env.Spec.Resources != nil {
		if v := env.Spec.Resources.CPU; v != "" {
			out.CPU = v
		}
		if v := env.Spec.Resources.Memory; v != "" {
			out.Memory = v
		}
		if v := env.Spec.Resources.DefaultCPU; v != "" {
			out.DefaultCPU = v
		}
		if v := env.Spec.Resources.DefaultMemory; v != "" {
			out.DefaultMemory = v
		}
	}
	return out
}

// reconcileLimitRange installs default per-container resources so that
// pods rendered by Helm charts (or hand-written manifests) without explicit
// resources still satisfy the ResourceQuota's limits.cpu/limits.memory
// requirement. Without this, any chart that omits container resources fails
// pod admission with "must specify limits.cpu/limits.memory" — visible as
// the Deployment's ReplicaSet sitting at READY 0/N forever.
//
// DefaultRequest mirrors Default — same value for both — so the K8s
// scheduler accounts for the same number it later enforces.
func (r *EnvironmentReconciler) reconcileLimitRange(ctx context.Context, env *devhubv1alpha1.Environment, nsName string) error {
	res := effectiveResources(env)
	defCPU, err := resource.ParseQuantity(res.DefaultCPU)
	if err != nil {
		return fmt.Errorf("spec.resources.defaultCpu %q: %w", res.DefaultCPU, err)
	}
	defMem, err := resource.ParseQuantity(res.DefaultMemory)
	if err != nil {
		return fmt.Errorf("spec.resources.defaultMemory %q: %w", res.DefaultMemory, err)
	}

	lr := &corev1.LimitRange{
		ObjectMeta: metav1.ObjectMeta{Name: envLimitRangeName, Namespace: nsName},
	}
	_, err = controllerutil.CreateOrUpdate(ctx, r.Client, lr, func() error {
		if lr.Labels == nil {
			lr.Labels = map[string]string{}
		}
		lr.Labels["app.kubernetes.io/managed-by"] = "devhub-operator"
		lr.Spec = corev1.LimitRangeSpec{
			Limits: []corev1.LimitRangeItem{{
				Type: corev1.LimitTypeContainer,
				Default: corev1.ResourceList{
					corev1.ResourceCPU:    defCPU,
					corev1.ResourceMemory: defMem,
				},
				DefaultRequest: corev1.ResourceList{
					corev1.ResourceCPU:    defCPU,
					corev1.ResourceMemory: defMem,
				},
			}},
		}
		return nil
	})
	return err
}

// reconcileResourceQuota caps total CPU/memory/storage/pod-count a single
// Environment can consume. CPU/memory caps come from spec.resources when set;
// storage + pod count stay hard-coded.
func (r *EnvironmentReconciler) reconcileResourceQuota(ctx context.Context, env *devhubv1alpha1.Environment, nsName string) error {
	res := effectiveResources(env)
	cpu, err := resource.ParseQuantity(res.CPU)
	if err != nil {
		return fmt.Errorf("spec.resources.cpu %q: %w", res.CPU, err)
	}
	mem, err := resource.ParseQuantity(res.Memory)
	if err != nil {
		return fmt.Errorf("spec.resources.memory %q: %w", res.Memory, err)
	}

	rq := &corev1.ResourceQuota{
		ObjectMeta: metav1.ObjectMeta{Name: envResourceQuotaName, Namespace: nsName},
	}
	_, err = controllerutil.CreateOrUpdate(ctx, r.Client, rq, func() error {
		if rq.Labels == nil {
			rq.Labels = map[string]string{}
		}
		rq.Labels["app.kubernetes.io/managed-by"] = "devhub-operator"
		// Carry the owning Environment so the label-based Watches() heals a
		// direct deletion of this ResourceQuota.
		rq.Labels[envLabel] = env.Name
		rq.Spec = corev1.ResourceQuotaSpec{
			Hard: corev1.ResourceList{
				corev1.ResourceLimitsCPU:       cpu,
				corev1.ResourceLimitsMemory:    mem,
				corev1.ResourceRequestsStorage: resource.MustParse(envQuotaStorage),
				corev1.ResourcePods:            resource.MustParse(envQuotaPods),
			},
		}
		return nil
	})
	return err
}
