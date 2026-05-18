/*
Copyright 2026.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0
*/

package controller

import (
	"context"
	"time"

	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/record"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	"sigs.k8s.io/controller-runtime/pkg/reconcile"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
)

// Cross-CR integration test: provisions a DeveloperEnvironment + an
// AppTemplate (builtin postgres) + an AppInstance referencing it, then
// asserts the full chain of K8s resources lands in the right namespace.
// Covers the realistic end-to-end flow that per-controller tests don't —
// `kubectl get all -n devhub-alpha` after this should show every artefact.
var _ = Describe("Cross-CR integration", func() {
	const (
		envName     = "alpha"
		expectedNS  = "devhub-alpha"
		templateName = "postgres"  // matches a builtin preset
		instanceName = "pg"
	)

	ctx := context.Background()
	devEnvKey := types.NamespacedName{Name: envName}
	tmplKey := types.NamespacedName{Name: templateName}
	instKey := types.NamespacedName{Name: instanceName, Namespace: expectedNS}

	AfterEach(func() {
		// Force-cleanup in dependency order: AppInstance → owned resources
		// (via OwnerReferences, GC'd when CR is deleted in real K8s but
		// envtest doesn't run GC, so be explicit), AppTemplate, then
		// DeveloperEnvironment + its namespace.
		inst := &devhubv1alpha1.AppInstance{}
		if err := k8sClient.Get(ctx, instKey, inst); err == nil {
			if controllerutil.RemoveFinalizer(inst, appInstanceFinalizer) {
				_ = k8sClient.Update(ctx, inst)
			}
			_ = k8sClient.Delete(ctx, inst)
		}
		_ = k8sClient.Delete(ctx, &appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: instanceName, Namespace: expectedNS}})
		_ = k8sClient.Delete(ctx, &corev1.Service{ObjectMeta: metav1.ObjectMeta{Name: instanceName, Namespace: expectedNS}})
		_ = k8sClient.Delete(ctx, &corev1.PersistentVolumeClaim{ObjectMeta: metav1.ObjectMeta{Name: instanceName, Namespace: expectedNS}})

		tmpl := &devhubv1alpha1.AppTemplate{}
		if err := k8sClient.Get(ctx, tmplKey, tmpl); err == nil {
			_ = k8sClient.Delete(ctx, tmpl)
		}

		devEnv := &devhubv1alpha1.DeveloperEnvironment{}
		if err := k8sClient.Get(ctx, devEnvKey, devEnv); err == nil {
			if controllerutil.RemoveFinalizer(devEnv, devEnvFinalizer) {
				_ = k8sClient.Update(ctx, devEnv)
			}
			_ = k8sClient.Delete(ctx, devEnv)
		}
		_ = k8sClient.Delete(ctx, &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: expectedNS}})
	})

	It("provisions namespace + AppInstance Deployment + Service end-to-end", func() {
		devEnvReconciler := &DeveloperEnvironmentReconciler{
			Client:   k8sClient,
			Scheme:   k8sClient.Scheme(),
			Recorder: record.NewFakeRecorder(10),
		}
		// AppTemplateReconciler is deliberately NOT instantiated here — its
		// instanceCount list call uses a field index that requires the
		// controller-runtime cache, which envtest's direct client doesn't
		// have. The AppInstance flow only needs the AppTemplate CR to exist
		// (it Get's it by name), not to be Reconcile'd.
		instReconciler := &AppInstanceReconciler{
			Client:   k8sClient,
			Scheme:   k8sClient.Scheme(),
			Recorder: record.NewFakeRecorder(10),
			// Routing left nil — exposed services without a Routing config
			// are skipped (RouteReady condition set to RoutingDisabled).
			// The test asserts on Deployment + Service only, not HTTPRoute.
		}

		By("Creating a DeveloperEnvironment")
		Expect(k8sClient.Create(ctx, &devhubv1alpha1.DeveloperEnvironment{
			ObjectMeta: metav1.ObjectMeta{Name: envName},
			Spec:       devhubv1alpha1.DeveloperEnvironmentSpec{OwnerEmail: "alpha@example.com"},
		})).To(Succeed())

		By("Reconciling the DeveloperEnvironment until the namespace exists")
		// Two reconciles: first adds the finalizer, second provisions.
		for range 2 {
			_, err := devEnvReconciler.Reconcile(ctx, reconcile.Request{NamespacedName: devEnvKey})
			Expect(err).NotTo(HaveOccurred())
		}
		ns := &corev1.Namespace{}
		Eventually(func() error {
			return k8sClient.Get(ctx, types.NamespacedName{Name: expectedNS}, ns)
		}, 5*time.Second, 100*time.Millisecond).Should(Succeed())

		By("Verifying the NetworkPolicy + ResourceQuota landed in the new namespace")
		Expect(k8sClient.Get(ctx, types.NamespacedName{Name: "devhub-env-policy", Namespace: expectedNS},
			&networkingv1.NetworkPolicy{})).To(Succeed())
		// ResourceQuota name is set by reconcileResourceQuota; check the
		// namespace has at least one.
		quotas := &corev1.ResourceQuotaList{}
		Expect(k8sClient.List(ctx, quotas, &client.ListOptions{Namespace: expectedNS})).To(Succeed())
		Expect(quotas.Items).NotTo(BeEmpty())

		By("Creating an AppTemplate (builtin postgres) directly — CEL admission validates it")
		Expect(k8sClient.Create(ctx, &devhubv1alpha1.AppTemplate{
			ObjectMeta: metav1.ObjectMeta{Name: templateName},
			Spec: devhubv1alpha1.AppTemplateSpec{
				DisplayName:   "PostgreSQL",
				NeedsPassword: true,
				Source: devhubv1alpha1.AppTemplateSource{
					Builtin: &devhubv1alpha1.BuiltinSource{Preset: "postgres"},
				},
			},
		})).To(Succeed())

		By("Creating an AppInstance referencing the template")
		Expect(k8sClient.Create(ctx, &devhubv1alpha1.AppInstance{
			ObjectMeta: metav1.ObjectMeta{Name: instanceName, Namespace: expectedNS},
			Spec:       devhubv1alpha1.AppInstanceSpec{TemplateRef: templateName},
		})).To(Succeed())

		By("Reconciling the AppInstance until its Deployment + Service exist")
		// First pass adds finalizer, second pass dispatches + applies.
		for range 2 {
			_, err := instReconciler.Reconcile(ctx, reconcile.Request{NamespacedName: instKey})
			Expect(err).NotTo(HaveOccurred())
		}

		Eventually(func() error {
			return k8sClient.Get(ctx, types.NamespacedName{Name: instanceName, Namespace: expectedNS},
				&appsv1.Deployment{})
		}, 5*time.Second, 100*time.Millisecond).Should(Succeed())

		Eventually(func() error {
			return k8sClient.Get(ctx, types.NamespacedName{Name: instanceName, Namespace: expectedNS},
				&corev1.Service{})
		}, 5*time.Second, 100*time.Millisecond).Should(Succeed())

		By("Asserting the credentials Secret was generated (NeedsPassword=true)")
		Eventually(func() error {
			return k8sClient.Get(ctx, types.NamespacedName{
				Name:      instanceName + "-credentials",
				Namespace: expectedNS,
			}, &corev1.Secret{})
		}, 5*time.Second, 100*time.Millisecond).Should(Succeed())

		By("Asserting AppInstance status.phase transitioned past Pending")
		Eventually(func(g Gomega) {
			updatedInst := &devhubv1alpha1.AppInstance{}
			g.Expect(k8sClient.Get(ctx, instKey, updatedInst)).To(Succeed())
			g.Expect(updatedInst.Status.Phase).To(BeElementOf("Provisioning", "Ready"))
		}, 5*time.Second, 100*time.Millisecond).Should(Succeed())

		By("Deleting the AppInstance triggers finalize cleanly")
		instToDelete := &devhubv1alpha1.AppInstance{}
		Expect(k8sClient.Get(ctx, instKey, instToDelete)).To(Succeed())
		Expect(k8sClient.Delete(ctx, instToDelete)).To(Succeed())
		_, err := instReconciler.Reconcile(ctx, reconcile.Request{NamespacedName: instKey})
		Expect(err).NotTo(HaveOccurred())
		Eventually(func() bool {
			err := k8sClient.Get(ctx, instKey, &devhubv1alpha1.AppInstance{})
			return apierrors.IsNotFound(err)
		}, 5*time.Second, 100*time.Millisecond).Should(BeTrue())
	})
})
