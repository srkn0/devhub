package routing

import (
	"fmt"
	"os"
	"text/template"

	"sigs.k8s.io/yaml"
)

const DefaultHostnameTemplate = "{{ .Name }}-{{ .Namespace }}.{{ .BaseDomain }}"

type Config struct {
	BaseDomain       string      `json:"baseDomain"`
	HostnameTemplate string      `json:"hostnameTemplate"`
	HTTP             *HTTPConfig `json:"http,omitempty"`

	// hostnameTmpl is parsed once at Load() time. RenderHostname uses it for
	// every call so we don't re-parse the same template per reconcile.
	hostnameTmpl *template.Template
}

type HTTPConfig struct {
	ParentRefs []ParentRef `json:"parentRefs"`
}

type ParentRef struct {
	Name        string `json:"name"`
	Namespace   string `json:"namespace"`
	SectionName string `json:"sectionName,omitempty"`
}

// Load reads routing config from a YAML file and validates it.
func Load(path string) (*Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read routing config %q: %w", path, err)
	}
	var cfg Config
	if err := yaml.Unmarshal(data, &cfg); err != nil {
		return nil, fmt.Errorf("parse routing config: %w", err)
	}
	if cfg.HostnameTemplate == "" {
		cfg.HostnameTemplate = DefaultHostnameTemplate
	}
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	tmpl, err := template.New("hostname").Option("missingkey=error").Parse(cfg.HostnameTemplate)
	if err != nil {
		return nil, fmt.Errorf("parse hostname template: %w", err)
	}
	cfg.hostnameTmpl = tmpl
	return &cfg, nil
}

func (c *Config) Validate() error {
	if c.BaseDomain == "" {
		return fmt.Errorf("routing.baseDomain is required")
	}
	if c.HTTP == nil || len(c.HTTP.ParentRefs) == 0 {
		return fmt.Errorf("routing.http.parentRefs must contain at least one entry")
	}
	for i, ref := range c.HTTP.ParentRefs {
		if ref.Name == "" || ref.Namespace == "" {
			return fmt.Errorf("routing.http.parentRefs[%d]: name and namespace are required", i)
		}
	}
	return nil
}
