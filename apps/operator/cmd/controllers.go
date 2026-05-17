package main

import (
	"fmt"

	ctrl "sigs.k8s.io/controller-runtime"

	"github.com/srkn0/devhub-operator/internal/controller"
	"github.com/srkn0/devhub-operator/internal/routing"
)

// registerControllers wires every reconciler into mgr. Each reconciler shares
// the manager's client + scheme + an event recorder named after the controller.
// AppInstance additionally receives the raw rest.Config so Helm-based
// templates can use the Helm v3 SDK (the controller-runtime cached client
// can't drive Helm — the SDK needs its own action.Configuration).
func registerControllers(mgr ctrl.Manager, routingCfg *routing.Config) error {
	if err := (&controller.WorkspaceReconciler{
		Client:   mgr.GetClient(),
		Scheme:   mgr.GetScheme(),
		Recorder: mgr.GetEventRecorderFor("workspace-controller"),
		Routing:  routingCfg,
	}).SetupWithManager(mgr); err != nil {
		return fmt.Errorf("setup Workspace: %w", err)
	}
	if err := (&controller.DeveloperEnvironmentReconciler{
		Client:   mgr.GetClient(),
		Scheme:   mgr.GetScheme(),
		Recorder: mgr.GetEventRecorderFor("developerenvironment-controller"),
	}).SetupWithManager(mgr); err != nil {
		return fmt.Errorf("setup DeveloperEnvironment: %w", err)
	}
	if err := (&controller.AppTemplateReconciler{
		Client:   mgr.GetClient(),
		Scheme:   mgr.GetScheme(),
		Recorder: mgr.GetEventRecorderFor("apptemplate-controller"),
	}).SetupWithManager(mgr); err != nil {
		return fmt.Errorf("setup AppTemplate: %w", err)
	}
	if err := (&controller.AppInstanceReconciler{
		Client:     mgr.GetClient(),
		Scheme:     mgr.GetScheme(),
		Recorder:   mgr.GetEventRecorderFor("appinstance-controller"),
		RestConfig: mgr.GetConfig(),
		Routing:    routingCfg,
	}).SetupWithManager(mgr); err != nil {
		return fmt.Errorf("setup AppInstance: %w", err)
	}
	// +kubebuilder:scaffold:builder
	return nil
}
