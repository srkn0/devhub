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
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/record"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	"sigs.k8s.io/controller-runtime/pkg/reconcile"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
)

// driveReconcile runs Reconcile a fixed number of times. The manager would
// normally re-enqueue automatically when our Update / Status.Patch fires a
// watch event; envtest doesn't run the manager loop so we drive the
// iterations manually. Three iterations covers: (1) finalizer-add,
// (2) provisioning + status init, (3) readiness pass. Calling Reconcile
// more times is harmless because every call is idempotent post-refactor.
func driveReconcile(r *WorkspaceReconciler, ctx context.Context, key types.NamespacedName) error {
	for range 3 {
		if _, err := r.Reconcile(ctx, reconcile.Request{NamespacedName: key}); err != nil {
			return err
		}
	}
	return nil
}

var _ = Describe("Workspace Controller", func() {
	const (
		resourceName = "test-workspace"
		namespace    = "default"
	)

	var (
		ctx        context.Context
		key        types.NamespacedName // Workspace CR — unprefixed
		depKey     types.NamespacedName // owned Deployment — prefixed (ws-…)
		svcKey     types.NamespacedName // owned Service — prefixed
		pvcKey     types.NamespacedName // owned PVC — prefixed + -config suffix
		reconciler *WorkspaceReconciler
	)

	BeforeEach(func() {
		ctx = context.Background()
		key = types.NamespacedName{Name: resourceName, Namespace: namespace}
		depKey = types.NamespacedName{Name: workspaceDeploymentName(resourceName), Namespace: namespace}
		svcKey = types.NamespacedName{Name: workspaceServiceName(resourceName), Namespace: namespace}
		pvcKey = types.NamespacedName{Name: workspacePVCName(resourceName), Namespace: namespace}
		reconciler = &WorkspaceReconciler{
			Client:   k8sClient,
			Scheme:   k8sClient.Scheme(),
			Recorder: record.NewFakeRecorder(10),
		}

		// Create the Workspace under test if it doesn't already exist.
		err := k8sClient.Get(ctx, key, &devhubv1alpha1.Workspace{})
		if err != nil && apierrors.IsNotFound(err) {
			Expect(k8sClient.Create(ctx, &devhubv1alpha1.Workspace{
				ObjectMeta: metav1.ObjectMeta{Name: resourceName, Namespace: namespace},
			})).To(Succeed())
		}
	})

	AfterEach(func() {
		// Force-cleanup: clear the finalizer (envtest has no GC) then delete.
		ws := &devhubv1alpha1.Workspace{}
		if err := k8sClient.Get(ctx, key, ws); err == nil {
			if controllerutil.RemoveFinalizer(ws, workspaceFinalizer) {
				_ = k8sClient.Update(ctx, ws)
			}
			_ = k8sClient.Delete(ctx, ws)
		}
		// Best-effort cleanup of owned resources; envtest doesn't run GC.
		_ = k8sClient.Delete(ctx, &appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: depKey.Name, Namespace: namespace}})
		_ = k8sClient.Delete(ctx, &corev1.Service{ObjectMeta: metav1.ObjectMeta{Name: svcKey.Name, Namespace: namespace}})
		_ = k8sClient.Delete(ctx, &corev1.PersistentVolumeClaim{ObjectMeta: metav1.ObjectMeta{Name: pvcKey.Name, Namespace: namespace}})
	})

	It("provisions Deployment, Service, and PVC for a new Workspace", func() {
		Expect(driveReconcile(reconciler, ctx, key)).To(Succeed())

		By("checking the Deployment exists")
		dep := &appsv1.Deployment{}
		Expect(k8sClient.Get(ctx, depKey, dep)).To(Succeed())
		Expect(dep.Spec.Template.Spec.Containers).To(HaveLen(1))
		Expect(dep.Spec.Template.Spec.Containers[0].Image).To(Equal("linuxserver/code-server"))

		By("checking the Service exists with port 8443")
		svc := &corev1.Service{}
		Expect(k8sClient.Get(ctx, svcKey, svc)).To(Succeed())
		Expect(svc.Spec.Ports).To(HaveLen(1))
		Expect(svc.Spec.Ports[0].Port).To(Equal(int32(8443)))

		By("checking the PVC exists")
		pvc := &corev1.PersistentVolumeClaim{}
		Expect(k8sClient.Get(ctx, pvcKey, pvc)).To(Succeed())
	})

	It("adds the finalizer on first reconcile", func() {
		Expect(driveReconcile(reconciler, ctx, key)).To(Succeed())

		ws := &devhubv1alpha1.Workspace{}
		Expect(k8sClient.Get(ctx, key, ws)).To(Succeed())
		Expect(controllerutil.ContainsFinalizer(ws, workspaceFinalizer)).To(BeTrue(),
			"finalizer should be present after reconcile")
	})

	It("tracks ObservedGeneration in status", func() {
		Expect(driveReconcile(reconciler, ctx, key)).To(Succeed())

		ws := &devhubv1alpha1.Workspace{}
		Expect(k8sClient.Get(ctx, key, ws)).To(Succeed())
		Expect(ws.Status.ObservedGeneration).To(Equal(ws.Generation),
			"ObservedGeneration must match Generation once reconciled")
	})

	It("sets Conditions[Ready] with ObservedGeneration", func() {
		Expect(driveReconcile(reconciler, ctx, key)).To(Succeed())

		ws := &devhubv1alpha1.Workspace{}
		Expect(k8sClient.Get(ctx, key, ws)).To(Succeed())

		var readyCond *metav1.Condition
		for i := range ws.Status.Conditions {
			if ws.Status.Conditions[i].Type == devhubv1alpha1.ConditionReady {
				readyCond = &ws.Status.Conditions[i]
				break
			}
		}
		Expect(readyCond).NotTo(BeNil(), "Ready condition should be set")
		Expect(readyCond.ObservedGeneration).To(Equal(ws.Generation))
	})

	It("is idempotent — second reconcile makes no spurious writes to Deployment", func() {
		Expect(driveReconcile(reconciler, ctx, key)).To(Succeed())

		dep := &appsv1.Deployment{}
		Expect(k8sClient.Get(ctx, depKey, dep)).To(Succeed())
		rvBefore := dep.ResourceVersion

		// Run another full reconcile pass without changing anything.
		Expect(driveReconcile(reconciler, ctx, key)).To(Succeed())

		Expect(k8sClient.Get(ctx, depKey, dep)).To(Succeed())
		Expect(dep.ResourceVersion).To(Equal(rvBefore),
			"Deployment should not have been modified by a no-op reconcile (was: %s → %s)",
			rvBefore, dep.ResourceVersion)
	})

	It("removes the finalizer on deletion", func() {
		Expect(driveReconcile(reconciler, ctx, key)).To(Succeed())

		// Delete the Workspace — envtest will set DeletionTimestamp but won't
		// actually remove it until the finalizer is gone.
		ws := &devhubv1alpha1.Workspace{}
		Expect(k8sClient.Get(ctx, key, ws)).To(Succeed())
		Expect(k8sClient.Delete(ctx, ws)).To(Succeed())

		Expect(driveReconcile(reconciler, ctx, key)).To(Succeed())

		// Workspace should be gone now (finalizer removed → API server actually deletes it).
		err := k8sClient.Get(ctx, key, ws)
		Expect(apierrors.IsNotFound(err)).To(BeTrue(),
			"Workspace should be deleted after finalizer removal, got: %v", err)
	})

	It("converges status.Ready=true when Deployment has Ready replicas", func() {
		Expect(driveReconcile(reconciler, ctx, key)).To(Succeed())

		// Bump the owned Deployment's status.ReadyReplicas to simulate the
		// pod being ready (envtest doesn't actually run pods).
		dep := &appsv1.Deployment{}
		Expect(k8sClient.Get(ctx, depKey, dep)).To(Succeed())
		dep.Status.ReadyReplicas = 1
		dep.Status.Replicas = 1
		Expect(k8sClient.Status().Update(ctx, dep)).To(Succeed())

		// Force a re-reconcile.
		Eventually(func(g Gomega) {
			g.Expect(driveReconcile(reconciler, ctx, key)).To(Succeed())
			ws := &devhubv1alpha1.Workspace{}
			g.Expect(k8sClient.Get(ctx, key, ws)).To(Succeed())
			g.Expect(ws.Status.Ready).To(BeTrue())
			g.Expect(ws.Status.Phase).To(Equal("Ready"))
		}, 5*time.Second, 250*time.Millisecond).Should(Succeed())
	})
})
