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

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/record"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	"sigs.k8s.io/controller-runtime/pkg/reconcile"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
)

// Covers reconcile paths that the cross-CR integration test doesn't:
// status.ObservedGeneration must advance on every reconcile path, including
// the early "template missing" exit.
var _ = Describe("AppInstance reconcile early-exit paths", func() {
	const (
		nsName       = "appinst-test-ns"
		instanceName = "orphan"
	)

	ctx := context.Background()
	instKey := types.NamespacedName{Name: instanceName, Namespace: nsName}

	BeforeEach(func() {
		_ = k8sClient.Create(ctx, &corev1.Namespace{
			ObjectMeta: metav1.ObjectMeta{Name: nsName},
		})
	})

	AfterEach(func() {
		inst := &devhubv1alpha1.AppInstance{}
		if err := k8sClient.Get(ctx, instKey, inst); err == nil {
			if controllerutil.RemoveFinalizer(inst, appInstanceFinalizer) {
				_ = k8sClient.Update(ctx, inst)
			}
			_ = k8sClient.Delete(ctx, inst)
		}
	})

	It("sets ObservedGeneration even when the AppTemplate is missing", func() {
		r := &AppInstanceReconciler{
			Client:   k8sClient,
			Scheme:   k8sClient.Scheme(),
			Recorder: record.NewFakeRecorder(10),
		}

		By("Creating an AppInstance that points at a non-existent template")
		Expect(k8sClient.Create(ctx, &devhubv1alpha1.AppInstance{
			ObjectMeta: metav1.ObjectMeta{Name: instanceName, Namespace: nsName},
			Spec:       devhubv1alpha1.AppInstanceSpec{TemplateRef: "does-not-exist"},
		})).To(Succeed())

		By("Reconciling — first pass adds the finalizer, second hits the template-missing exit")
		for range 2 {
			_, err := r.Reconcile(ctx, reconcile.Request{NamespacedName: instKey})
			Expect(err).NotTo(HaveOccurred())
		}

		By("Asserting status.phase is Failed and ObservedGeneration tracks the spec generation")
		Eventually(func(g Gomega) {
			updated := &devhubv1alpha1.AppInstance{}
			g.Expect(k8sClient.Get(ctx, instKey, updated)).To(Succeed())
			g.Expect(updated.Status.Phase).To(Equal("Failed"))
			// The template-missing early return must still advance
			// ObservedGeneration so consumers can tell the failure reflects
			// the current spec, not a stale one.
			g.Expect(updated.Status.ObservedGeneration).To(Equal(updated.Generation))
			g.Expect(updated.Status.ObservedGeneration).NotTo(BeZero())
		}, 5*time.Second, 100*time.Millisecond).Should(Succeed())
	})
})
