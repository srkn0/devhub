/*
Copyright 2026.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
*/

package controller

import (
	"context"
	"fmt"

	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	logf "sigs.k8s.io/controller-runtime/pkg/log"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
)

const (
	devEnvFinalizer     = "developerenvironment.devhub.srkn.me/finalizer"
	typeAvailableDevEnv = "Available"
	typeDegradedDevEnv  = "Degraded"
)

// DeveloperEnvironmentReconciler reconciles a DeveloperEnvironment object.
type DeveloperEnvironmentReconciler struct {
	client.Client
	Scheme   *runtime.Scheme
	Recorder record.EventRecorder
}

// +kubebuilder:rbac:groups=devhub.srkn.me,resources=developerenvironments,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=developerenvironments/status,verbs=get;update;patch
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=developerenvironments/finalizers,verbs=update
// +kubebuilder:rbac:groups=core,resources=namespaces,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=networking.k8s.io,resources=networkpolicies,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=events,verbs=create;patch

func (r *DeveloperEnvironmentReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	log := logf.FromContext(ctx)

	devEnv := &devhubv1alpha1.DeveloperEnvironment{}
	if err := r.Get(ctx, req.NamespacedName, devEnv); err != nil {
		if apierrors.IsNotFound(err) {
			return ctrl.Result{}, nil
		}
		return ctrl.Result{}, err
	}

	if len(devEnv.Status.Conditions) == 0 {
		meta.SetStatusCondition(&devEnv.Status.Conditions, metav1.Condition{
			Type:    typeAvailableDevEnv,
			Status:  metav1.ConditionUnknown,
			Reason:  "Reconciling",
			Message: "Starting reconciliation",
		})
		devEnv.Status.Phase = "Provisioning"
		if err := r.Status().Update(ctx, devEnv); err != nil {
			return ctrl.Result{}, err
		}
		if err := r.Get(ctx, req.NamespacedName, devEnv); err != nil {
			return ctrl.Result{}, err
		}
	}

	if devEnv.GetDeletionTimestamp() != nil {
		if controllerutil.ContainsFinalizer(devEnv, devEnvFinalizer) {
			log.Info("Finalizing DeveloperEnvironment", "name", devEnv.Name)
			meta.SetStatusCondition(&devEnv.Status.Conditions, metav1.Condition{
				Type:    typeDegradedDevEnv,
				Status:  metav1.ConditionUnknown,
				Reason:  "Finalizing",
				Message: fmt.Sprintf("Finalizing %s", devEnv.Name),
			})
			devEnv.Status.Phase = "Terminating"
			if err := r.Status().Update(ctx, devEnv); err != nil {
				return ctrl.Result{}, err
			}
			if r.Recorder != nil {
				r.Recorder.Event(devEnv, "Normal", "Deleting",
					fmt.Sprintf("DeveloperEnvironment %s is being deleted", devEnv.Name))
			}
			if err := r.Get(ctx, req.NamespacedName, devEnv); err != nil {
				return ctrl.Result{}, err
			}
			meta.SetStatusCondition(&devEnv.Status.Conditions, metav1.Condition{
				Type:    typeDegradedDevEnv,
				Status:  metav1.ConditionTrue,
				Reason:  "Finalizing",
				Message: "Finalizer operations complete",
			})
			if err := r.Status().Update(ctx, devEnv); err != nil {
				return ctrl.Result{}, err
			}
			if ok := controllerutil.RemoveFinalizer(devEnv, devEnvFinalizer); !ok {
				return ctrl.Result{}, fmt.Errorf("failed to remove finalizer")
			}
			return ctrl.Result{}, r.Update(ctx, devEnv)
		}
		return ctrl.Result{}, nil
	}

	if !controllerutil.ContainsFinalizer(devEnv, devEnvFinalizer) {
		controllerutil.AddFinalizer(devEnv, devEnvFinalizer)
		if err := r.Update(ctx, devEnv); err != nil {
			return ctrl.Result{}, err
		}
		return ctrl.Result{Requeue: true}, nil
	}

	nsName := "devhub-" + devEnv.Name
	ns := &corev1.Namespace{}
	if err := r.Get(ctx, client.ObjectKey{Name: nsName}, ns); err != nil {
		if !apierrors.IsNotFound(err) {
			return ctrl.Result{}, err
		}
		desired := r.namespaceForDevEnv(devEnv, nsName)
		if err := ctrl.SetControllerReference(devEnv, desired, r.Scheme); err != nil {
			return ctrl.Result{}, err
		}
		if err := r.Create(ctx, desired); err != nil {
			log.Error(err, "Failed to create Namespace", "namespace", nsName)
			return ctrl.Result{}, err
		}
		log.Info("Created Namespace", "namespace", nsName)
	}

	npName := "devhub-env-policy"
	np := &networkingv1.NetworkPolicy{}
	if err := r.Get(ctx, client.ObjectKey{Name: npName, Namespace: nsName}, np); err != nil {
		if !apierrors.IsNotFound(err) {
			return ctrl.Result{}, err
		}
		desired := r.networkPolicyForDevEnv(nsName, npName)
		if err := r.Create(ctx, desired); err != nil {
			log.Error(err, "Failed to create NetworkPolicy")
			return ctrl.Result{}, err
		}
		log.Info("Created NetworkPolicy", "namespace", nsName)
	}

	meta.SetStatusCondition(&devEnv.Status.Conditions, metav1.Condition{
		Type:    typeAvailableDevEnv,
		Status:  metav1.ConditionTrue,
		Reason:  "Reconciling",
		Message: fmt.Sprintf("Namespace %s provisioned", nsName),
	})
	devEnv.Status.NamespaceName = nsName
	devEnv.Status.Phase = "Ready"
	if err := r.Status().Update(ctx, devEnv); err != nil {
		return ctrl.Result{}, err
	}
	if r.Recorder != nil {
		r.Recorder.Event(devEnv, "Normal", "Provisioned",
			fmt.Sprintf("Environment %s ready (namespace: %s)", devEnv.Name, nsName))
	}
	return ctrl.Result{}, nil
}

func (r *DeveloperEnvironmentReconciler) namespaceForDevEnv(devEnv *devhubv1alpha1.DeveloperEnvironment, nsName string) *corev1.Namespace {
	return &corev1.Namespace{
		ObjectMeta: metav1.ObjectMeta{
			Name: nsName,
			Labels: map[string]string{
				"app.kubernetes.io/managed-by":   "devhub-operator",
				"devhub.srkn.me/environment":     devEnv.Name,
				"devhub.srkn.me/dev-namespace":   "true",
			},
			// Email addresses are not valid K8s label values (contain '@'),
			// so we store them as annotations instead.
			Annotations: map[string]string{
				"devhub.srkn.me/owner-email": devEnv.Spec.OwnerEmail,
			},
		},
	}
}

func (r *DeveloperEnvironmentReconciler) networkPolicyForDevEnv(nsName, npName string) *networkingv1.NetworkPolicy {
	tcp := corev1.ProtocolTCP
	udp := corev1.ProtocolUDP
	port53TCP := intstr.FromInt32(53)
	port53UDP := intstr.FromInt32(53)
	port443 := intstr.FromInt32(443)

	return &networkingv1.NetworkPolicy{
		ObjectMeta: metav1.ObjectMeta{
			Name:      npName,
			Namespace: nsName,
			Labels:    map[string]string{"app.kubernetes.io/managed-by": "devhub-operator"},
		},
		Spec: networkingv1.NetworkPolicySpec{
			PodSelector: metav1.LabelSelector{},
			PolicyTypes: []networkingv1.PolicyType{
				networkingv1.PolicyTypeIngress,
				networkingv1.PolicyTypeEgress,
			},
			Ingress: []networkingv1.NetworkPolicyIngressRule{
				{From: []networkingv1.NetworkPolicyPeer{{PodSelector: &metav1.LabelSelector{}}}},
				{From: []networkingv1.NetworkPolicyPeer{{
					NamespaceSelector: &metav1.LabelSelector{
						MatchLabels: map[string]string{"devhub.srkn.me/gateway": "true"},
					},
				}}},
			},
			Egress: []networkingv1.NetworkPolicyEgressRule{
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
				{
					Ports: []networkingv1.NetworkPolicyPort{{Protocol: &tcp, Port: &port443}},
				},
				{
					To: []networkingv1.NetworkPolicyPeer{{PodSelector: &metav1.LabelSelector{}}},
				},
			},
		},
	}
}

// SetupWithManager sets up the controller with the Manager.
func (r *DeveloperEnvironmentReconciler) SetupWithManager(mgr ctrl.Manager) error {
	return ctrl.NewControllerManagedBy(mgr).
		For(&devhubv1alpha1.DeveloperEnvironment{}).
		Named("developerenvironment").
		Owns(&corev1.Namespace{}).
		Complete(r)
}
