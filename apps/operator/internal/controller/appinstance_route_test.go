/*
Copyright 2026.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
*/

package controller

import (
	"testing"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	"github.com/srkn0/devhub-operator/internal/templates"
)

// effectiveExpose is the single decision point for "should this AppInstance
// be auto-exposed via HTTPRoute?" — the API enforces the per-source-type
// requirements at create time, but this function is the defence in depth
// against hand-written kubectl YAML that bypasses the API.
func TestEffectiveExpose(t *testing.T) {
	port8080 := int32(8080)

	cases := []struct {
		name        string
		template    devhubv1alpha1.AppTemplate
		wantNil     bool
		wantPort    int32
		wantBackend string // expected BackendServiceName ("" = use default)
	}{
		{
			name: "builtin postgres / no expose / no preset default → nil (TCP only)",
			template: devhubv1alpha1.AppTemplate{
				Spec: devhubv1alpha1.AppTemplateSpec{
					Source: devhubv1alpha1.AppTemplateSource{
						Builtin: &devhubv1alpha1.BuiltinSource{Preset: "postgres"},
					},
				},
			},
			wantNil: true,
		},
		{
			name: "builtin nats / no expose / has preset default → preset port",
			template: devhubv1alpha1.AppTemplate{
				Spec: devhubv1alpha1.AppTemplateSpec{
					Source: devhubv1alpha1.AppTemplateSource{
						Builtin: &devhubv1alpha1.BuiltinSource{Preset: "nats"},
					},
				},
			},
			wantNil:  false,
			wantPort: templates.Presets["nats"].ExposeHttpPort,
		},
		{
			name: "custom / explicit expose / no backend → use port, default backend",
			template: devhubv1alpha1.AppTemplate{
				Spec: devhubv1alpha1.AppTemplateSpec{
					Expose: &devhubv1alpha1.ExposeSpec{HttpPort: &port8080},
					Source: devhubv1alpha1.AppTemplateSource{
						Custom: &devhubv1alpha1.CustomSource{Image: "nginx"},
					},
				},
			},
			wantNil:  false,
			wantPort: 8080,
		},
		{
			name: "helm / explicit expose WITH backendServiceName → honour it",
			template: devhubv1alpha1.AppTemplate{
				Spec: devhubv1alpha1.AppTemplateSpec{
					Expose: &devhubv1alpha1.ExposeSpec{
						HttpPort:           &port8080,
						BackendServiceName: "my-release-nginx",
					},
					Source: devhubv1alpha1.AppTemplateSource{
						Helm: &devhubv1alpha1.HelmSource{Repo: "https://x", Chart: "nginx"},
					},
				},
			},
			wantNil:     false,
			wantPort:    8080,
			wantBackend: "my-release-nginx",
		},
		{
			name: "helm / expose set but no backendServiceName → nil (defence in depth)",
			template: devhubv1alpha1.AppTemplate{
				Spec: devhubv1alpha1.AppTemplateSpec{
					Expose: &devhubv1alpha1.ExposeSpec{HttpPort: &port8080},
					Source: devhubv1alpha1.AppTemplateSource{
						Helm: &devhubv1alpha1.HelmSource{Repo: "https://x", Chart: "nginx"},
					},
				},
			},
			wantNil: true,
		},
		{
			name: "manifest / expose set but no backendServiceName → nil",
			template: devhubv1alpha1.AppTemplate{
				Spec: devhubv1alpha1.AppTemplateSpec{
					Expose: &devhubv1alpha1.ExposeSpec{HttpPort: &port8080},
					Source: devhubv1alpha1.AppTemplateSource{
						Manifest: &devhubv1alpha1.ManifestSource{Inline: "apiVersion: v1\nkind: Service\n"},
					},
				},
			},
			wantNil: true,
		},
		{
			name: "manifest / expose WITH backendServiceName → honour it",
			template: devhubv1alpha1.AppTemplate{
				Spec: devhubv1alpha1.AppTemplateSpec{
					Expose: &devhubv1alpha1.ExposeSpec{
						HttpPort:           &port8080,
						BackendServiceName: "frontend",
					},
					Source: devhubv1alpha1.AppTemplateSource{
						Manifest: &devhubv1alpha1.ManifestSource{Inline: "apiVersion: v1\nkind: Service\n"},
					},
				},
			},
			wantNil:     false,
			wantPort:    8080,
			wantBackend: "frontend",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := effectiveExpose(&tc.template)
			if tc.wantNil {
				if got != nil {
					t.Fatalf("expected nil expose, got %+v", got)
				}
				return
			}
			if got == nil {
				t.Fatal("expected non-nil expose, got nil")
			}
			if got.HttpPort == nil || *got.HttpPort != tc.wantPort {
				t.Errorf("port = %v, want %d", got.HttpPort, tc.wantPort)
			}
			if got.BackendServiceName != tc.wantBackend {
				t.Errorf("backend = %q, want %q", got.BackendServiceName, tc.wantBackend)
			}
		})
	}
}
