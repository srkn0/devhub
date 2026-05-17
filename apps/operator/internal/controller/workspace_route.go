package controller

import (
	"context"
	"fmt"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	gatewayv1 "sigs.k8s.io/gateway-api/apis/v1"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	"github.com/srkn0/devhub-operator/internal/routing"
)

const workspaceHTTPPort int32 = 8443

// reconcileHTTPRoute ensures the Workspace's HTTPRoute exists and matches the
// desired spec. The operator owns the entire HTTPRoute Spec — the routing
// config is admin-controlled, so user-extensibility on this resource is not a
// design goal. CreateOrUpdate replaces the previous "Get + Create / Update
// existing.Spec = route.Spec" pattern, which clobbered OwnerReferences and
// raced with the API server's resourceVersion.
func (r *WorkspaceReconciler) reconcileHTTPRoute(ctx context.Context, ws *devhubv1alpha1.Workspace) error {
	if r.Routing == nil {
		return nil
	}

	// HTTPRoute metadata.name carries the `ws-` prefix (shared namespace with
	// AppInstance routes; bare names would collide). hostnameKey stays as the
	// workspace's bare name so the user-facing URL doesn't carry the prefix.
	// Backend Service name matches the prefixed Service produced by
	// reconcileService.
	desired, err := routing.BuildHTTPRoute(
		r.Routing,
		workspaceRouteName(ws.Name),    // routeName  → K8s HTTPRoute.metadata.name
		ws.Name,                        // hostnameKey → input to the hostname template
		ws.Namespace,
		workspaceServiceName(ws.Name),  // backendRef Service name
		workspaceHTTPPort,
		"/",
	)
	if err != nil {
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
		return ctrl.SetControllerReference(ws, route, r.Scheme)
	})
	if err != nil {
		return fmt.Errorf("apply HTTPRoute: %w", err)
	}

	hostname, err := r.Routing.RenderHostname(ws.Name, ws.Namespace)
	if err != nil {
		return err
	}
	ws.Status.URL = routing.URLForHostname(hostname, "/")
	return nil
}
