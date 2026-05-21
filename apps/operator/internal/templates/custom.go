package templates

import (
	"fmt"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/intstr"
	"sigs.k8s.io/controller-runtime/pkg/client"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
)

// BuildCustomResources builds a Deployment (+ optional Service and PVC) from a
// CustomSource. Template-defined env vars and instance-level envOverrides both
// land inline on the container, overrides winning name collisions.
func BuildCustomResources(ns, name string, src *devhubv1alpha1.CustomSource, envOverrides []corev1.EnvVar) ([]client.Object, error) {
	lbs := labels(name)

	container := corev1.Container{
		Name:  name,
		Image: src.Image,
	}

	for _, p := range src.Ports {
		container.Ports = append(container.Ports, corev1.ContainerPort{
			Name:          p.Name,
			ContainerPort: p.Port,
		})
	}

	// Env goes inline on the container — not into an envFrom Secret — so that
	// editing the template's env vars actually propagates. The apply layer
	// copies a Deployment's containers wholesale each reconcile but treats
	// Secret data as create-only, which would freeze an envFrom Secret at its
	// first-created value. Inline env also rolls pods on change, matching how
	// builtin presets handle env.
	templateEnv := make([]corev1.EnvVar, 0, len(src.Env))
	for _, e := range src.Env {
		templateEnv = append(templateEnv, corev1.EnvVar{Name: e.Name, Value: e.Value})
	}
	container.Env = MergeEnv(templateEnv, envOverrides)

	if src.Resources != nil {
		reqs := corev1.ResourceList{}
		if src.Resources.CPU != "" {
			qty, err := resource.ParseQuantity(src.Resources.CPU)
			if err != nil {
				return nil, fmt.Errorf("invalid CPU quantity %q: %w", src.Resources.CPU, err)
			}
			reqs[corev1.ResourceCPU] = qty
		}
		if src.Resources.Memory != "" {
			qty, err := resource.ParseQuantity(src.Resources.Memory)
			if err != nil {
				return nil, fmt.Errorf("invalid memory quantity %q: %w", src.Resources.Memory, err)
			}
			reqs[corev1.ResourceMemory] = qty
		}
		if len(reqs) > 0 {
			container.Resources = corev1.ResourceRequirements{
				Requests: reqs,
				Limits:   reqs,
			}
		}
	}

	var volumes []corev1.Volume
	if src.Storage != "" {
		container.VolumeMounts = append(container.VolumeMounts, corev1.VolumeMount{
			Name:      name + "-data",
			MountPath: "/data",
		})
		volumes = append(volumes, pvcVolume(name))
	}

	deploy := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns},
		Spec: appsv1.DeploymentSpec{
			Selector: &metav1.LabelSelector{MatchLabels: lbs},
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{Labels: lbs},
				Spec: corev1.PodSpec{
					Containers: []corev1.Container{container},
					Volumes:    volumes,
				},
			},
		},
	}

	var objs []client.Object

	if src.Storage != "" {
		vol, err := pvc(ns, name, src.Storage)
		if err != nil {
			return nil, err
		}
		objs = append(objs, vol)
	}
	objs = append(objs, deploy)

	if len(src.Ports) > 0 {
		ports := make([]corev1.ServicePort, len(src.Ports))
		for i, p := range src.Ports {
			ports[i] = corev1.ServicePort{
				Name:       p.Name,
				Port:       p.Port,
				TargetPort: intstr.FromInt32(p.Port),
			}
		}
		objs = append(objs, svc(ns, name, ports))
	}

	ApplyBaselineHardening(objs)
	return objs, nil
}
