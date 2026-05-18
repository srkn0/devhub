package routing

import (
	"fmt"
	"strings"
)

type hostnameVars struct {
	Name       string
	Namespace  string
	BaseDomain string
}

// RenderHostname evaluates Config.HostnameTemplate with the given name and
// namespace. Uses the *template.Template parsed once in Load() — re-parsing
// per reconcile is unnecessary work given templates never change at runtime.
func (c *Config) RenderHostname(name, namespace string) (string, error) {
	if c.hostnameTmpl == nil {
		return "", fmt.Errorf("hostname template not parsed; was the Config built via routing.Load?")
	}
	var sb strings.Builder
	if err := c.hostnameTmpl.Execute(&sb, hostnameVars{
		Name:       name,
		Namespace:  namespace,
		BaseDomain: c.BaseDomain,
	}); err != nil {
		return "", fmt.Errorf("render hostname: %w", err)
	}
	host := sb.String()
	if host == "" {
		return "", fmt.Errorf("rendered hostname is empty")
	}
	return host, nil
}
