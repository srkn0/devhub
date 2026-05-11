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
	"time"

	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"sigs.k8s.io/controller-runtime/pkg/reconcile"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
)

var _ = Describe("DeveloperEnvironment Controller", func() {
	Context("When reconciling a new DeveloperEnvironment", func() {
		const envName = "test-env"
		const expectedNS = "devhub-test-env"
		ctx := context.Background()
		devEnvKey := types.NamespacedName{Name: envName}

		AfterEach(func() {
			devEnv := &devhubv1alpha1.DeveloperEnvironment{}
			if err := k8sClient.Get(ctx, devEnvKey, devEnv); err == nil {
				_ = k8sClient.Delete(ctx, devEnv)
				// Run reconciler to process the deletion finalizer so the object is fully removed.
				reconciler := &DeveloperEnvironmentReconciler{Client: k8sClient, Scheme: k8sClient.Scheme()}
				_, _ = reconciler.Reconcile(ctx, reconcile.Request{NamespacedName: devEnvKey})
				Eventually(func() bool {
					err := k8sClient.Get(ctx, devEnvKey, &devhubv1alpha1.DeveloperEnvironment{})
					return apierrors.IsNotFound(err)
				}, 10*time.Second, 100*time.Millisecond).Should(BeTrue())
			}
		})

		It("should create a Namespace and NetworkPolicy", func() {
			By("Creating a DeveloperEnvironment CR")
			devEnv := &devhubv1alpha1.DeveloperEnvironment{
				ObjectMeta: metav1.ObjectMeta{Name: envName},
				Spec: devhubv1alpha1.DeveloperEnvironmentSpec{
					OwnerEmail: "test@example.com",
				},
			}
			Expect(k8sClient.Create(ctx, devEnv)).To(Succeed())

			By("Running the reconciler")
			reconciler := &DeveloperEnvironmentReconciler{
				Client: k8sClient,
				Scheme: k8sClient.Scheme(),
			}
			// First reconcile adds finalizer and requeues
			_, err := reconciler.Reconcile(ctx, reconcile.Request{NamespacedName: devEnvKey})
			Expect(err).NotTo(HaveOccurred())
			// Second reconcile creates Namespace + NetworkPolicy
			_, err = reconciler.Reconcile(ctx, reconcile.Request{NamespacedName: devEnvKey})
			Expect(err).NotTo(HaveOccurred())

			By("Verifying the Namespace was created")
			ns := &corev1.Namespace{}
			Eventually(func() error {
				return k8sClient.Get(ctx, types.NamespacedName{Name: expectedNS}, ns)
			}, 10*time.Second, 100*time.Millisecond).Should(Succeed())
			Expect(ns.Annotations["devhub.srkn.me/owner-email"]).To(Equal("test@example.com"))
			Expect(ns.Labels["devhub.srkn.me/environment"]).To(Equal(envName))

			By("Verifying the NetworkPolicy was created")
			np := &networkingv1.NetworkPolicy{}
			Expect(k8sClient.Get(ctx, types.NamespacedName{
				Name:      "devhub-env-policy",
				Namespace: expectedNS,
			}, np)).To(Succeed())

			By("Verifying status is Ready")
			updated := &devhubv1alpha1.DeveloperEnvironment{}
			Expect(k8sClient.Get(ctx, devEnvKey, updated)).To(Succeed())
			Expect(updated.Status.Phase).To(Equal("Ready"))
			Expect(updated.Status.NamespaceName).To(Equal(expectedNS))
		})

		It("should clean up on deletion", func() {
			devEnv := &devhubv1alpha1.DeveloperEnvironment{
				ObjectMeta: metav1.ObjectMeta{Name: envName},
				Spec:       devhubv1alpha1.DeveloperEnvironmentSpec{OwnerEmail: "del@example.com"},
			}
			Expect(k8sClient.Create(ctx, devEnv)).To(Succeed())

			reconciler := &DeveloperEnvironmentReconciler{Client: k8sClient, Scheme: k8sClient.Scheme()}
			_, _ = reconciler.Reconcile(ctx, reconcile.Request{NamespacedName: devEnvKey})
			_, _ = reconciler.Reconcile(ctx, reconcile.Request{NamespacedName: devEnvKey})

			Expect(k8sClient.Delete(ctx, devEnv)).To(Succeed())
			_, err := reconciler.Reconcile(ctx, reconcile.Request{NamespacedName: devEnvKey})
			Expect(err).NotTo(HaveOccurred())

			Eventually(func() bool {
				err := k8sClient.Get(ctx, devEnvKey, &devhubv1alpha1.DeveloperEnvironment{})
				return apierrors.IsNotFound(err)
			}, 10*time.Second, 100*time.Millisecond).Should(BeTrue())
		})
	})
})
