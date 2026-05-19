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
	envDefaultRequestCPU    = "100m"
	envDefaultRequestMemory = "128Mi"
	envDefaultLimitCPU      = "500m"
	envDefaultLimitMemory   = "512Mi"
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
		ns.Labels["devhub.srkn.me/environment"] = env.Name
		ns.Labels["devhub.srkn.me/dev-namespace"] = "true"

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

// reconcileNetworkPolicy creates the egress-only policy that keeps dev
// workloads from reaching arbitrary cluster-internal services. Ingress is
// unrestricted so Traefik / Gateway controllers can reach pods directly.
func (r *EnvironmentReconciler) reconcileNetworkPolicy(ctx context.Context, nsName string) error {
	tcp := corev1.ProtocolTCP
	udp := corev1.ProtocolUDP
	port53TCP := intstr.FromInt32(53)
	port53UDP := intstr.FromInt32(53)
	port443 := intstr.FromInt32(443)

	np := &networkingv1.NetworkPolicy{
		ObjectMeta: metav1.ObjectMeta{Name: envNetworkPolicyName, Namespace: nsName},
	}
	_, err := controllerutil.CreateOrUpdate(ctx, r.Client, np, func() error {
		if np.Labels == nil {
			np.Labels = map[string]string{}
		}
		np.Labels["app.kubernetes.io/managed-by"] = "devhub-operator"
		np.Spec = networkingv1.NetworkPolicySpec{
			PodSelector: metav1.LabelSelector{},
			PolicyTypes: []networkingv1.PolicyType{networkingv1.PolicyTypeEgress},
			Egress: []networkingv1.NetworkPolicyEgressRule{
				// DNS to kube-system.
				{
					To: []networkingv1.NetworkPolicyPeer{{
						NamespaceSelector: &metav1.LabelSelector{
							MatchLabels: map[string]string{"kubernetes.io/metadata.name": "kube-system"},
						},
					}},
					Ports: []networkingv1.NetworkPolicyPort{
						{Protocol: &tcp, Port: &port53TCP},
						{Protocol: &udp, Port: &port53UDP},
					},
				},
				// Outbound HTTPS to the internet.
				{Ports: []networkingv1.NetworkPolicyPort{{Protocol: &tcp, Port: &port443}}},
				// Same-namespace pod-to-pod (workspace ↔ AppInstance).
				{To: []networkingv1.NetworkPolicyPeer{{PodSelector: &metav1.LabelSelector{}}}},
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
