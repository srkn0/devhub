package controller

import (
	"context"
	"fmt"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/types"
	ctrl "sigs.k8s.io/controller-runtime"
	gatewayv1 "sigs.k8s.io/gateway-api/apis/v1"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	"github.com/srkn0/devhub-operator/internal/routing"
)

const workspaceHTTPPort int32 = 8443

// reconcileHTTPRoute always creates an HTTPRoute for the Workspace, routing
// traffic to the workspace Service on port 8443. The Service is marked
// appProtocol=https so Gateway controllers know to use TLS to the backend.
// Updates workspace.Status.URL on success.
func (r *WorkspaceReconciler) reconcileHTTPRoute(ctx context.Context, workspace *devhubv1alpha1.Workspace) error {
	if r.Routing == nil {
		return nil
	}

	route, err := routing.BuildHTTPRoute(r.Routing, workspace.Name, workspace.Namespace, workspace.Name, workspaceHTTPPort, "/")
	if err != nil {
		return fmt.Errorf("build HTTPRoute: %w", err)
	}
	if err := ctrl.SetControllerReference(workspace, route, r.Scheme); err != nil {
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

	hostname, err := r.Routing.RenderHostname(workspace.Name, workspace.Namespace)
	if err != nil {
		return err
	}
	workspace.Status.URL = routing.URLForHostname(hostname, "/")
	return nil
}
