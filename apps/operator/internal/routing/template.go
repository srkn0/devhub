package routing

import (
	"fmt"
	"strings"
	"text/template"
)

type hostnameVars struct {
	Name       string
	Namespace  string
	BaseDomain string
}

// RenderHostname evaluates Config.HostnameTemplate with the given name and namespace.
func (c *Config) RenderHostname(name, namespace string) (string, error) {
	tmpl, err := template.New("hostname").Option("missingkey=error").Parse(c.HostnameTemplate)
	if err != nil {
		return "", fmt.Errorf("parse hostname template: %w", err)
	}
	var sb strings.Builder
	if err := tmpl.Execute(&sb, hostnameVars{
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
