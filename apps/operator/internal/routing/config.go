package routing

import (
	"fmt"
	"os"

	"sigs.k8s.io/yaml"
)

const DefaultHostnameTemplate = "{{ .Name }}-{{ .Namespace }}.{{ .BaseDomain }}"

type Config struct {
	BaseDomain       string      `json:"baseDomain"`
	HostnameTemplate string      `json:"hostnameTemplate"`
	HTTP             *HTTPConfig `json:"http,omitempty"`
	TCP              *TCPConfig  `json:"tcp,omitempty"`
}

type HTTPConfig struct {
	ParentRefs []ParentRef `json:"parentRefs"`
}

type TCPConfig struct {
	Enabled   bool               `json:"enabled"`
	ParentRef ParentRef          `json:"parentRef"`
	PortPool  []TCPListenerEntry `json:"portPool"`
}

type ParentRef struct {
	Name        string `json:"name"`
	Namespace   string `json:"namespace"`
	SectionName string `json:"sectionName,omitempty"`
}

type TCPListenerEntry struct {
	SectionName string `json:"sectionName"`
	Port        int32  `json:"port"`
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
	if c.TCP != nil && c.TCP.Enabled {
		if c.TCP.ParentRef.Name == "" || c.TCP.ParentRef.Namespace == "" {
			return fmt.Errorf("routing.tcp.parentRef: name and namespace are required when tcp is enabled")
		}
		if len(c.TCP.PortPool) == 0 {
			return fmt.Errorf("routing.tcp.portPool must contain at least one entry when tcp is enabled")
		}
		seen := make(map[string]bool, len(c.TCP.PortPool))
		for i, entry := range c.TCP.PortPool {
			if entry.SectionName == "" {
				return fmt.Errorf("routing.tcp.portPool[%d]: sectionName is required", i)
			}
			if entry.Port <= 0 {
				return fmt.Errorf("routing.tcp.portPool[%d]: port must be positive", i)
			}
			if seen[entry.SectionName] {
				return fmt.Errorf("routing.tcp.portPool: duplicate sectionName %q", entry.SectionName)
			}
			seen[entry.SectionName] = true
		}
	}
	return nil
}
