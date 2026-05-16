package routing

import "fmt"

// AllocateTCPSection picks a sectionName/port from cfg.TCP.PortPool that is not
// already in `used`. If `existing` matches an entry still in the pool, that
// entry is returned (stable, idempotent allocation across reconciles).
// Returns an error when TCP routing is disabled, the pool is empty, or all
// entries are taken.
func (cfg *Config) AllocateTCPSection(used []string, existing string) (string, int32, error) {
	if cfg == nil || cfg.TCP == nil || !cfg.TCP.Enabled {
		return "", 0, fmt.Errorf("TCP routing is not enabled")
	}
	if len(cfg.TCP.PortPool) == 0 {
		return "", 0, fmt.Errorf("TCP port pool is empty")
	}
	if existing != "" {
		for _, entry := range cfg.TCP.PortPool {
			if entry.SectionName == existing {
				return entry.SectionName, entry.Port, nil
			}
		}
	}
	usedSet := make(map[string]bool, len(used))
	for _, u := range used {
		usedSet[u] = true
	}
	for _, entry := range cfg.TCP.PortPool {
		if !usedSet[entry.SectionName] {
			return entry.SectionName, entry.Port, nil
		}
	}
	return "", 0, fmt.Errorf("TCP port pool exhausted (%d entries)", len(cfg.TCP.PortPool))
}
