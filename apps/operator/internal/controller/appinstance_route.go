package controller

import (
	"context"
	"fmt"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/types"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	gatewayv1 "sigs.k8s.io/gateway-api/apis/v1"
	gatewayv1a2 "sigs.k8s.io/gateway-api/apis/v1alpha2"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	"github.com/srkn0/devhub-operator/internal/routing"
	"github.com/srkn0/devhub-operator/internal/templates"
)

// effectiveExpose resolves the Expose for an AppTemplate, falling back to builtin defaults.
// Returns nil for templates that don't auto-expose.
func effectiveExpose(tmpl *devhubv1alpha1.AppTemplate) *devhubv1alpha1.ExposeSpec {
	if tmpl.Spec.Expose != nil {
		return tmpl.Spec.Expose
	}
	if tmpl.Spec.Source.Builtin == nil {
		return nil
	}
	preset, ok := templates.Presets[tmpl.Spec.Source.Builtin.Preset]
	if !ok {
		return nil
	}
	switch {
	case preset.ExposeHttpPort > 0:
		port := preset.ExposeHttpPort
		return &devhubv1alpha1.ExposeSpec{HttpPort: &port}
	case preset.ExposeTcpPort > 0:
		port := preset.ExposeTcpPort
		return &devhubv1alpha1.ExposeSpec{TcpPort: &port}
	}
	return nil
}

// reconcileHTTPRoute creates or updates an HTTPRoute for the AppInstance.
// It also populates instance.Status.URL on success.
// Helm and manifest source types are skipped (the operator does not know their Service shape).
func (r *AppInstanceReconciler) reconcileHTTPRoute(
	ctx context.Context,
	instance *devhubv1alpha1.AppInstance,
	tmpl *devhubv1alpha1.AppTemplate,
	expose *devhubv1alpha1.ExposeSpec,
) error {
	if r.Routing == nil || r.Routing.HTTP == nil || len(r.Routing.HTTP.ParentRefs) == 0 {
		return nil
	}
	if expose == nil || expose.HttpPort == nil {
		return nil
	}
	if tmpl.Spec.Source.Helm != nil || tmpl.Spec.Source.Manifest != nil {
		return nil
	}

	route, err := routing.BuildHTTPRoute(r.Routing, instance.Name, instance.Namespace, instance.Name, *expose.HttpPort, expose.Path)
	if err != nil {
		return fmt.Errorf("build HTTPRoute: %w", err)
	}
	if err := ctrl.SetControllerReference(instance, route, r.Scheme); err != nil {
		return fmt.Errorf("set owner on HTTPRoute: %w", err)
	}

	existing := &gatewayv1.HTTPRoute{}
	err = r.Get(ctx, types.NamespacedName{Name: route.Name, Namespace: route.Namespace}, existing)
	switch {
	case apierrors.IsNotFound(err):
		if err := r.Create(ctx, route); err != nil {
			return fmt.Errorf("create HTTPRoute: %w", err)
		}
	case err != nil:
		return fmt.Errorf("get HTTPRoute: %w", err)
	default:
		existing.Spec = route.Spec
		existing.OwnerReferences = route.OwnerReferences
		if err := r.Update(ctx, existing); err != nil {
			return fmt.Errorf("update HTTPRoute: %w", err)
		}
	}

	hostname, err := r.Routing.RenderHostname(instance.Name, instance.Namespace)
	if err != nil {
		return err
	}
	instance.Status.URL = routing.URLForHostname(hostname, expose.Path)
	return nil
}

// reconcileTCPRoute creates or updates a TCPRoute for the AppInstance.
// Allocates a sectionName from the routing config's TCP port pool (idempotent
// when the instance already holds an allocation). Populates
// instance.Status.TcpPort / TcpSectionName / TcpEndpoint.
// Helm and manifest source types are skipped — those bring their own routes.
func (r *AppInstanceReconciler) reconcileTCPRoute(
	ctx context.Context,
	instance *devhubv1alpha1.AppInstance,
	tmpl *devhubv1alpha1.AppTemplate,
	expose *devhubv1alpha1.ExposeSpec,
) error {
	if r.Routing == nil || r.Routing.TCP == nil || !r.Routing.TCP.Enabled {
		return nil
	}
	if expose == nil || expose.TcpPort == nil {
		return nil
	}
	if tmpl.Spec.Source.Helm != nil || tmpl.Spec.Source.Manifest != nil {
		return nil
	}

	// Build the "used" set by listing all AppInstances cluster-wide.
	list := &devhubv1alpha1.AppInstanceList{}
	if err := r.List(ctx, list); err != nil {
		return fmt.Errorf("list AppInstances: %w", err)
	}
	var used []string
	for i := range list.Items {
		other := &list.Items[i]
		if other.UID == instance.UID {
			continue
		}
		if other.Status.TcpSectionName != "" {
			used = append(used, other.Status.TcpSectionName)
		}
	}

	sectionName, port, err := r.Routing.AllocateTCPSection(used, instance.Status.TcpSectionName)
	if err != nil {
		return fmt.Errorf("allocate TCP listener: %w", err)
	}

	route, err := routing.BuildTCPRoute(r.Routing, instance.Name, instance.Namespace, instance.Name, sectionName, *expose.TcpPort)
	if err != nil {
		return fmt.Errorf("build TCPRoute: %w", err)
	}
	if err := ctrl.SetControllerReference(instance, route, r.Scheme); err != nil {
		return fmt.Errorf("set owner on TCPRoute: %w", err)
	}

	existing := &gatewayv1a2.TCPRoute{}
	err = r.Get(ctx, types.NamespacedName{Name: route.Name, Namespace: route.Namespace}, existing)
	switch {
	case apierrors.IsNotFound(err):
		if err := r.Create(ctx, route); err != nil {
			return fmt.Errorf("create TCPRoute: %w", err)
		}
	case err != nil:
		return fmt.Errorf("get TCPRoute: %w", err)
	default:
		existing.Spec = route.Spec
		existing.OwnerReferences = route.OwnerReferences
		if err := r.Update(ctx, existing); err != nil {
			return fmt.Errorf("update TCPRoute: %w", err)
		}
	}

	instance.Status.TcpSectionName = sectionName
	allocPort := port
	instance.Status.TcpPort = &allocPort
	instance.Status.TcpEndpoint = fmt.Sprintf("%s:%d", r.Routing.BaseDomain, port)
	return nil
}

// compile-time assertion: route types are client.Objects so r.Get/Create/Update accept them.
var _ client.Object = (*gatewayv1.HTTPRoute)(nil)
var _ client.Object = (*gatewayv1a2.TCPRoute)(nil)
