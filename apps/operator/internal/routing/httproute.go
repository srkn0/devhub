package routing

import (
	"fmt"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/utils/ptr"
	gatewayv1 "sigs.k8s.io/gateway-api/apis/v1"
)

// BuildHTTPRoute builds an HTTPRoute attaching to the configured HTTP parentRefs,
// routing traffic for the rendered hostname/path to the named Service:port in `namespace`.
//
// `routeName` is used for metadata.name of the HTTPRoute itself (must be unique
// per namespace) while `hostnameKey` is the .Name passed to the hostname
// template — typically the parent CR's name. They're separated so callers can
// prefix the K8s resource (avoid same-namespace name collisions across CR
// kinds) while keeping the user-facing URL stable.
//
// The returned object has no controller reference; callers must set it via
// ctrl.SetControllerReference.
func BuildHTTPRoute(cfg *Config, routeName, hostnameKey, namespace, serviceName string, port int32, path string) (*gatewayv1.HTTPRoute, error) {
	if cfg == nil || cfg.HTTP == nil || len(cfg.HTTP.ParentRefs) == 0 {
		return nil, fmt.Errorf("routing.http is not configured")
	}
	hostname, err := cfg.RenderHostname(hostnameKey, namespace)
	if err != nil {
		return nil, err
	}
	if path == "" {
		path = "/"
	}

	route := &gatewayv1.HTTPRoute{
		ObjectMeta: metav1.ObjectMeta{
			Name:      routeName,
			Namespace: namespace,
		},
		Spec: gatewayv1.HTTPRouteSpec{
			CommonRouteSpec: gatewayv1.CommonRouteSpec{
				ParentRefs: parentRefsToGateway(cfg.HTTP.ParentRefs),
			},
			Hostnames: []gatewayv1.Hostname{gatewayv1.Hostname(hostname)},
			Rules: []gatewayv1.HTTPRouteRule{{
				Matches: []gatewayv1.HTTPRouteMatch{{
					Path: &gatewayv1.HTTPPathMatch{
						Type:  ptr.To(gatewayv1.PathMatchPathPrefix),
						Value: ptr.To(path),
					},
				}},
				BackendRefs: []gatewayv1.HTTPBackendRef{{
					BackendRef: gatewayv1.BackendRef{
						BackendObjectReference: gatewayv1.BackendObjectReference{
							Name: gatewayv1.ObjectName(serviceName),
							Port: ptr.To(gatewayv1.PortNumber(port)),
						},
					},
				}},
			}},
		},
	}
	return route, nil
}

// URLForHostname returns the public URL for the rendered hostname and path.
func URLForHostname(hostname, path string) string {
	if path == "" || path == "/" {
		return "https://" + hostname
	}
	return "https://" + hostname + path
}

func parentRefsToGateway(refs []ParentRef) []gatewayv1.ParentReference {
	out := make([]gatewayv1.ParentReference, 0, len(refs))
	gwGroup := gatewayv1.Group("gateway.networking.k8s.io")
	gwKind := gatewayv1.Kind("Gateway")
	for _, ref := range refs {
		pr := gatewayv1.ParentReference{
			Group:     &gwGroup,
			Kind:      &gwKind,
			Name:      gatewayv1.ObjectName(ref.Name),
			Namespace: ptr.To(gatewayv1.Namespace(ref.Namespace)),
		}
		if ref.SectionName != "" {
			pr.SectionName = ptr.To(gatewayv1.SectionName(ref.SectionName))
		}
		out = append(out, pr)
	}
	return out
}
