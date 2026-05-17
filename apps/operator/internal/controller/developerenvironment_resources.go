package controller

import (
	"context"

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
	devEnvNetworkPolicyName = "devhub-env-policy"
	devEnvResourceQuotaName = "devhub-env-quota"

	// Default quota caps. Hard-coded for now; promote to
	// DeveloperEnvironmentSpec.Limits when the operator gains tenancy.
	devEnvQuotaCPU     = "8"
	devEnvQuotaMemory  = "16Gi"
	devEnvQuotaStorage = "100Gi"
	devEnvQuotaPods    = "30"
)

// reconcileNamespace ensures the dev-environment Namespace exists and carries
// the standard label set. The DeveloperEnvironment is the controller owner so
// deleting the CR cascade-GCs the Namespace (and everything in it).
func (r *DeveloperEnvironmentReconciler) reconcileNamespace(ctx context.Context, devEnv *devhubv1alpha1.DeveloperEnvironment, nsName string) error {
	ns := &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: nsName}}
	_, err := controllerutil.CreateOrUpdate(ctx, r.Client, ns, func() error {
		if ns.Labels == nil {
			ns.Labels = map[string]string{}
		}
		ns.Labels["app.kubernetes.io/managed-by"] = "devhub-operator"
		ns.Labels["devhub.srkn.me/environment"] = devEnv.Name
		ns.Labels["devhub.srkn.me/dev-namespace"] = "true"

		if ns.Annotations == nil {
			ns.Annotations = map[string]string{}
		}
		// '@' is not a valid label-value rune, so the owner email rides on
		// an annotation rather than a label.
		ns.Annotations["devhub.srkn.me/owner-email"] = devEnv.Spec.OwnerEmail

		return ctrl.SetControllerReference(devEnv, ns, r.Scheme)
	})
	return err
}

// reconcileNetworkPolicy creates the egress-only policy that keeps dev
// workloads from reaching arbitrary cluster-internal services. Ingress is
// unrestricted so Traefik / Gateway controllers can reach pods directly.
func (r *DeveloperEnvironmentReconciler) reconcileNetworkPolicy(ctx context.Context, nsName string) error {
	tcp := corev1.ProtocolTCP
	udp := corev1.ProtocolUDP
	port53TCP := intstr.FromInt32(53)
	port53UDP := intstr.FromInt32(53)
	port443 := intstr.FromInt32(443)

	np := &networkingv1.NetworkPolicy{
		ObjectMeta: metav1.ObjectMeta{Name: devEnvNetworkPolicyName, Namespace: nsName},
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

// reconcileResourceQuota caps total CPU/memory/storage/pod-count a single
// DeveloperEnvironment can consume. Prevents a runaway AppInstance from
// exhausting the node. Limits are currently hard-coded; promote to spec when
// per-tenant tiers are needed.
func (r *DeveloperEnvironmentReconciler) reconcileResourceQuota(ctx context.Context, nsName string) error {
	rq := &corev1.ResourceQuota{
		ObjectMeta: metav1.ObjectMeta{Name: devEnvResourceQuotaName, Namespace: nsName},
	}
	_, err := controllerutil.CreateOrUpdate(ctx, r.Client, rq, func() error {
		if rq.Labels == nil {
			rq.Labels = map[string]string{}
		}
		rq.Labels["app.kubernetes.io/managed-by"] = "devhub-operator"
		rq.Spec = corev1.ResourceQuotaSpec{
			Hard: corev1.ResourceList{
				corev1.ResourceLimitsCPU:              resource.MustParse(devEnvQuotaCPU),
				corev1.ResourceLimitsMemory:           resource.MustParse(devEnvQuotaMemory),
				corev1.ResourceRequestsStorage:        resource.MustParse(devEnvQuotaStorage),
				corev1.ResourcePods:                   resource.MustParse(devEnvQuotaPods),
			},
		}
		return nil
	})
	return err
}
