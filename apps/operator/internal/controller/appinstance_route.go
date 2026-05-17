package controller

import (
	"context"
	"fmt"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	gatewayv1 "sigs.k8s.io/gateway-api/apis/v1"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	"github.com/srkn0/devhub-operator/internal/routing"
	"github.com/srkn0/devhub-operator/internal/templates"
)

// typeRouteReady is the AppInstance status condition that reports whether
// the operator has reconciled an HTTPRoute for this instance. Operators and
// users debugging "why don't I see a Web UI URL?" should consult this.
const typeRouteReady = "RouteReady"

// effectiveExpose resolves the Expose for an AppTemplate, falling back to builtin
// preset defaults. Returns nil for templates that don't auto-expose externally
// (TCP backing services intentionally stay ClusterIP-only).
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
	if preset.ExposeHttpPort > 0 {
		port := preset.ExposeHttpPort
		return &devhubv1alpha1.ExposeSpec{HttpPort: &port}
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
	// Routing wasn't configured at operator startup (no --routing-config
	// flag, or the loaded config had no parentRefs). Make this visible on
	// the AppInstance so users debugging a missing Web UI URL can see why.
	if r.Routing == nil || r.Routing.HTTP == nil || len(r.Routing.HTTP.ParentRefs) == 0 {
		setRouteCondition(instance, metav1.ConditionFalse, "RoutingDisabled",
			"Operator started without --routing-config; HTTPRoutes are not being reconciled.")
		return nil
	}
	if tmpl.Spec.Source.Helm != nil || tmpl.Spec.Source.Manifest != nil {
		// Helm/manifest templates bring their own routes (or none); the operator
		// doesn't infer them. Don't surface a condition — that's by design.
		return nil
	}
	if expose == nil || expose.HttpPort == nil {
		setRouteCondition(instance, metav1.ConditionFalse, "NotExposed",
			"This template does not declare spec.expose; no Web UI URL is provisioned.")
		return nil
	}

	route, err := routing.BuildHTTPRoute(r.Routing, instance.Name, instance.Namespace, instance.Name, *expose.HttpPort, expose.Path)
	if err != nil {
		setRouteCondition(instance, metav1.ConditionFalse, "BuildFailed", err.Error())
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
			setRouteCondition(instance, metav1.ConditionFalse, "CreateFailed", err.Error())
			return fmt.Errorf("create HTTPRoute: %w", err)
		}
	case err != nil:
		return fmt.Errorf("get HTTPRoute: %w", err)
	default:
		existing.Spec = route.Spec
		existing.OwnerReferences = route.OwnerReferences
		if err := r.Update(ctx, existing); err != nil {
			setRouteCondition(instance, metav1.ConditionFalse, "UpdateFailed", err.Error())
			return fmt.Errorf("update HTTPRoute: %w", err)
		}
	}

	hostname, err := r.Routing.RenderHostname(instance.Name, instance.Namespace)
	if err != nil {
		return err
	}
	instance.Status.URL = routing.URLForHostname(hostname, expose.Path)
	setRouteCondition(instance, metav1.ConditionTrue, "RouteReady",
		fmt.Sprintf("HTTPRoute %s/%s reconciled.", route.Namespace, route.Name))
	return nil
}

func setRouteCondition(instance *devhubv1alpha1.AppInstance, status metav1.ConditionStatus, reason, message string) {
	meta.SetStatusCondition(&instance.Status.Conditions, metav1.Condition{
		Type:    typeRouteReady,
		Status:  status,
		Reason:  reason,
		Message: message,
	})
}

// compile-time assertion: HTTPRoute is a client.Object.
var _ client.Object = (*gatewayv1.HTTPRoute)(nil)
