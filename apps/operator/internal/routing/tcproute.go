package routing

import (
	"fmt"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/utils/ptr"
	gatewayv1 "sigs.k8s.io/gateway-api/apis/v1"
	gatewayv1a2 "sigs.k8s.io/gateway-api/apis/v1alpha2"
)

// BuildTCPRoute builds a TCPRoute attaching to the configured TCP parentRef's
// named listener (sectionName), routing TCP traffic to the named Service:port
// in `namespace`. Callers must set the controller reference.
func BuildTCPRoute(cfg *Config, name, namespace, serviceName, sectionName string, port int32) (*gatewayv1a2.TCPRoute, error) {
	if cfg == nil || cfg.TCP == nil || !cfg.TCP.Enabled {
		return nil, fmt.Errorf("TCP routing is not enabled")
	}
	if sectionName == "" {
		return nil, fmt.Errorf("TCPRoute requires a sectionName")
	}

	gwGroup := gatewayv1.Group("gateway.networking.k8s.io")
	gwKind := gatewayv1.Kind("Gateway")
	parent := gatewayv1.ParentReference{
		Group:       &gwGroup,
		Kind:        &gwKind,
		Name:        gatewayv1.ObjectName(cfg.TCP.ParentRef.Name),
		Namespace:   ptr.To(gatewayv1.Namespace(cfg.TCP.ParentRef.Namespace)),
		SectionName: ptr.To(gatewayv1.SectionName(sectionName)),
	}

	route := &gatewayv1a2.TCPRoute{
		ObjectMeta: metav1.ObjectMeta{
			Name:      name + "-tcp",
			Namespace: namespace,
		},
		Spec: gatewayv1a2.TCPRouteSpec{
			CommonRouteSpec: gatewayv1.CommonRouteSpec{
				ParentRefs: []gatewayv1.ParentReference{parent},
			},
			Rules: []gatewayv1a2.TCPRouteRule{{
				BackendRefs: []gatewayv1.BackendRef{{
					BackendObjectReference: gatewayv1.BackendObjectReference{
						Name: gatewayv1.ObjectName(serviceName),
						Port: ptr.To(gatewayv1.PortNumber(port)),
					},
				}},
			}},
		},
	}
	return route, nil
}
