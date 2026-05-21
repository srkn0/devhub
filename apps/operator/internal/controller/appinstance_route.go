package controller

import (
	"context"
	"fmt"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	gatewayv1 "sigs.k8s.io/gateway-api/apis/v1"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	cond "github.com/srkn0/devhub-operator/internal/condition"
	"github.com/srkn0/devhub-operator/internal/routing"
	"github.com/srkn0/devhub-operator/internal/templates"
)

// effectiveExpose resolves the Expose for an AppTemplate. Returns nil for
// templates that shouldn't be auto-exposed:
//   - TCP backing services stay ClusterIP-only by design (no expose declared
//     and no preset default).
//   - Helm and manifest templates that declared spec.expose but didn't name
//     a backendServiceName — without a concrete Service to point at, we
//     can't build an HTTPRoute. The API rejects this combination at create
//     time; defending again here keeps a hand-written kubectl YAML from
//     wedging the reconcile.
//
// All "should we route?" logic lives here so reconcileHTTPRoute can rely on
// a single nil-check.
func effectiveExpose(tmpl *devhubv1alpha1.AppTemplate) *devhubv1alpha1.ExposeSpec {
	if tmpl.Spec.Expose != nil {
		if (tmpl.Spec.Source.Helm != nil || tmpl.Spec.Source.Manifest != nil) && tmpl.Spec.Expose.BackendServiceName == "" {
			return nil
		}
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

// reconcileHTTPRoute creates or updates the AppInstance's HTTPRoute. Sets
// Status.URL on success; clears it on any "no route" outcome so a stale URL
// from a previous reconcile doesn't survive a template edit that removed
// expose.
func (r *AppInstanceReconciler) reconcileHTTPRoute(
	ctx context.Context,
	instance *devhubv1alpha1.AppInstance,
	expose *devhubv1alpha1.ExposeSpec,
) error {
	// Clear by default; the success path below re-populates URL.
	instance.Status.URL = ""

	// Routing wasn't configured at operator startup. Surface a condition so
	// users debugging "where's my Web UI URL?" can see why.
	if r.Routing == nil || r.Routing.HTTP == nil || len(r.Routing.HTTP.ParentRefs) == 0 {
		cond.Set(&instance.Status.Conditions, instance.Generation, devhubv1alpha1.ConditionRouteReady,
			metav1.ConditionFalse, devhubv1alpha1.ReasonRoutingDisabled,
			"Operator started without --routing-config; HTTPRoutes are not being reconciled.")
		return nil
	}
	if expose == nil || expose.HttpPort == nil {
		// effectiveExpose already absorbed the Helm/manifest skip; this is the
		// regular "template doesn't auto-expose" case (e.g., postgres, redis).
		cond.Set(&instance.Status.Conditions, instance.Generation, devhubv1alpha1.ConditionRouteReady,
			metav1.ConditionFalse, devhubv1alpha1.ReasonNotExposed,
			"This template does not declare spec.expose; no Web UI URL is provisioned.")
		return nil
	}

	// AppInstance keeps the bare instance name for both the K8s HTTPRoute
	// metadata.name and the hostname-template key — users depend on the
	// Service DNS shorthand (`psql -h postgres`), so we don't prefix here.
	// The backend Service name defaults to the AppInstance name (builtin
	// and custom sources create exactly one Service of that name); helm
	// and manifest templates must override via spec.expose.backendServiceName
	// because their charts/manifests may create Services with arbitrary
	// names.
	backendServiceName := expose.BackendServiceName
	if backendServiceName == "" {
		backendServiceName = instance.Name
	}
	desired, err := routing.BuildHTTPRoute(
		r.Routing,
		instance.Name, // routeName
		instance.Name, // hostnameKey
		instance.Namespace,
		backendServiceName,
		*expose.HttpPort,
		expose.Path,
	)
	if err != nil {
		cond.Set(&instance.Status.Conditions, instance.Generation, devhubv1alpha1.ConditionRouteReady,
			metav1.ConditionFalse, "BuildFailed", err.Error())
		return fmt.Errorf("build HTTPRoute: %w", err)
	}

	route := &gatewayv1.HTTPRoute{
		ObjectMeta: metav1.ObjectMeta{
			Name:      desired.Name,
			Namespace: desired.Namespace,
		},
	}
	_, err = controllerutil.CreateOrUpdate(ctx, r.Client, route, func() error {
		route.Spec = desired.Spec
		route.Labels = desired.Labels
		route.Annotations = desired.Annotations
		return ctrl.SetControllerReference(instance, route, r.Scheme)
	})
	if err != nil {
		cond.Set(&instance.Status.Conditions, instance.Generation, devhubv1alpha1.ConditionRouteReady,
			metav1.ConditionFalse, "ApplyFailed", err.Error())
		return fmt.Errorf("apply HTTPRoute: %w", err)
	}

	hostname, err := r.Routing.RenderHostname(instance.Name, instance.Namespace)
	if err != nil {
		cond.Set(&instance.Status.Conditions, instance.Generation, devhubv1alpha1.ConditionRouteReady,
			metav1.ConditionFalse, "RenderFailed", err.Error())
		return fmt.Errorf("render hostname: %w", err)
	}
	instance.Status.URL = routing.URLForHostname(hostname, expose.Path)
	cond.Set(&instance.Status.Conditions, instance.Generation, devhubv1alpha1.ConditionRouteReady,
		metav1.ConditionTrue, devhubv1alpha1.ReasonRouteReady,
		fmt.Sprintf("HTTPRoute %s/%s reconciled.", route.Namespace, route.Name))
	return nil
}
