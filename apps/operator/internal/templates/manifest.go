// Package templates provides resource builders for AppTemplate source types.
package templates

import (
	"io"
	"strings"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/util/yaml"
)

// ParseManifestObjects parses a multi-document YAML string into Unstructured objects,
// forcing all objects into the given namespace.
func ParseManifestObjects(ns, inline string) ([]unstructured.Unstructured, error) {
	decoder := yaml.NewYAMLOrJSONDecoder(strings.NewReader(inline), 4096)
	var objs []unstructured.Unstructured
	for {
		var obj unstructured.Unstructured
		if err := decoder.Decode(&obj); err != nil {
			if err == io.EOF {
				break
			}
			return nil, err
		}
		if obj.GetKind() == "" {
			continue
		}
		obj.SetNamespace(ns)
		objs = append(objs, obj)
	}
	return objs, nil
}
