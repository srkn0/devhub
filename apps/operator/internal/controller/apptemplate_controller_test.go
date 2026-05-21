/*
Copyright 2026.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0
*/

package controller

import (
	"context"
	"reflect"
	"sort"
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/util/workqueue"
	"sigs.k8s.io/controller-runtime/pkg/event"
	"sigs.k8s.io/controller-runtime/pkg/reconcile"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
)

// validateAppTemplateSource is the entire job of the AppTemplate reconciler
// (counting referencing instances is the only other side effect). Pure
// function — table tests are the right tool.
func TestValidateAppTemplateSource(t *testing.T) {
	cases := []struct {
		name       string
		spec       devhubv1alpha1.AppTemplateSpec
		wantStatus metav1.ConditionStatus
		wantReason string
	}{
		// builtin
		{
			name: "builtin/known preset is valid",
			spec: devhubv1alpha1.AppTemplateSpec{
				Source: devhubv1alpha1.AppTemplateSource{
					Builtin: &devhubv1alpha1.BuiltinSource{Preset: "postgres"},
				},
			},
			wantStatus: metav1.ConditionTrue,
			wantReason: "ValidPreset",
		},
		{
			name: "builtin/unknown preset is rejected",
			spec: devhubv1alpha1.AppTemplateSpec{
				Source: devhubv1alpha1.AppTemplateSource{
					Builtin: &devhubv1alpha1.BuiltinSource{Preset: "cassandra"},
				},
			},
			wantStatus: metav1.ConditionFalse,
			wantReason: "UnknownPreset",
		},
		// custom
		{
			name: "custom/minimal valid spec",
			spec: devhubv1alpha1.AppTemplateSpec{
				Source: devhubv1alpha1.AppTemplateSource{
					Custom: &devhubv1alpha1.CustomSource{Image: "nginx:1.25"},
				},
			},
			wantStatus: metav1.ConditionTrue,
			wantReason: "ValidCustom",
		},
		{
			name: "custom/missing image is rejected",
			spec: devhubv1alpha1.AppTemplateSpec{
				Source: devhubv1alpha1.AppTemplateSource{
					Custom: &devhubv1alpha1.CustomSource{Image: ""},
				},
			},
			wantStatus: metav1.ConditionFalse,
			wantReason: "MissingImage",
		},
		{
			name: "custom/invalid CPU quantity is rejected",
			spec: devhubv1alpha1.AppTemplateSpec{
				Source: devhubv1alpha1.AppTemplateSource{
					Custom: &devhubv1alpha1.CustomSource{
						Image:     "nginx:1.25",
						Resources: &devhubv1alpha1.ResourceSpec{CPU: "potato"},
					},
				},
			},
			wantStatus: metav1.ConditionFalse,
			wantReason: "InvalidResource",
		},
		{
			name: "custom/invalid memory quantity is rejected",
			spec: devhubv1alpha1.AppTemplateSpec{
				Source: devhubv1alpha1.AppTemplateSource{
					Custom: &devhubv1alpha1.CustomSource{
						Image:     "nginx:1.25",
						Resources: &devhubv1alpha1.ResourceSpec{Memory: "lots"},
					},
				},
			},
			wantStatus: metav1.ConditionFalse,
			wantReason: "InvalidResource",
		},
		// helm
		{
			name: "helm/repo + chart is valid",
			spec: devhubv1alpha1.AppTemplateSpec{
				Source: devhubv1alpha1.AppTemplateSource{
					Helm: &devhubv1alpha1.HelmSource{
						Repo:  "https://charts.bitnami.com/bitnami",
						Chart: "kafka",
					},
				},
			},
			wantStatus: metav1.ConditionTrue,
			wantReason: "ValidHelm",
		},
		{
			name: "helm/missing repo is rejected",
			spec: devhubv1alpha1.AppTemplateSpec{
				Source: devhubv1alpha1.AppTemplateSource{
					Helm: &devhubv1alpha1.HelmSource{Repo: "", Chart: "kafka"},
				},
			},
			wantStatus: metav1.ConditionFalse,
			wantReason: "IncompleteHelmSource",
		},
		{
			name: "helm/missing chart is rejected",
			spec: devhubv1alpha1.AppTemplateSpec{
				Source: devhubv1alpha1.AppTemplateSource{
					Helm: &devhubv1alpha1.HelmSource{Repo: "https://example.com", Chart: ""},
				},
			},
			wantStatus: metav1.ConditionFalse,
			wantReason: "IncompleteHelmSource",
		},
		// manifest
		{
			name: "manifest/well-formed YAML is valid",
			spec: devhubv1alpha1.AppTemplateSpec{
				Source: devhubv1alpha1.AppTemplateSource{
					Manifest: &devhubv1alpha1.ManifestSource{
						Inline: "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: x\ndata:\n  k: v\n",
					},
				},
			},
			wantStatus: metav1.ConditionTrue,
			wantReason: "ValidManifest",
		},
		{
			name: "manifest/malformed YAML is rejected",
			spec: devhubv1alpha1.AppTemplateSpec{
				Source: devhubv1alpha1.AppTemplateSource{
					Manifest: &devhubv1alpha1.ManifestSource{
						Inline: "apiVersion: v1\nkind: ConfigMap\n  metadata:\n",
					},
				},
			},
			wantStatus: metav1.ConditionFalse,
			wantReason: devhubv1alpha1.ReasonManifestInvalid,
		},
		// defensive default — admission CEL forbids this in practice, but the
		// reconciler must still produce a deterministic failure if it sneaks
		// through (e.g. a CRD downgrade).
		{
			name: "no source set is rejected",
			spec: devhubv1alpha1.AppTemplateSpec{
				Source: devhubv1alpha1.AppTemplateSource{},
			},
			wantStatus: metav1.ConditionFalse,
			wantReason: devhubv1alpha1.ReasonNoSource,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			tmpl := &devhubv1alpha1.AppTemplate{Spec: tc.spec}
			status, reason, msg := validateAppTemplateSource(tmpl)
			if status != tc.wantStatus {
				t.Errorf("status = %v, want %v (msg: %q)", status, tc.wantStatus, msg)
			}
			if reason != tc.wantReason {
				t.Errorf("reason = %q, want %q (msg: %q)", reason, tc.wantReason, msg)
			}
			if msg == "" {
				t.Errorf("expected non-empty message for status=%v reason=%q", status, reason)
			}
		})
	}
}

// appInstanceToTemplateHandler keeps AppTemplate.status.instanceCount accurate
// by re-reconciling the affected template(s) on AppInstance lifecycle events.
// The subtle case is a templateRef retarget: both the old and the new
// template must be enqueued, or the old one's count is left stale-high.
func TestAppInstanceToTemplateHandler(t *testing.T) {
	h := appInstanceToTemplateHandler()
	ctx := context.Background()
	newQueue := func() workqueue.TypedRateLimitingInterface[reconcile.Request] {
		return workqueue.NewTypedRateLimitingQueue(
			workqueue.DefaultTypedControllerRateLimiter[reconcile.Request](),
		)
	}
	drain := func(q workqueue.TypedRateLimitingInterface[reconcile.Request]) []string {
		names := []string{}
		for q.Len() > 0 {
			item, shutdown := q.Get()
			if shutdown {
				break
			}
			names = append(names, item.Name)
			q.Done(item)
		}
		sort.Strings(names)
		return names
	}
	instance := func(ref string) *devhubv1alpha1.AppInstance {
		return &devhubv1alpha1.AppInstance{Spec: devhubv1alpha1.AppInstanceSpec{TemplateRef: ref}}
	}

	t.Run("create enqueues the instance's templateRef", func(t *testing.T) {
		q := newQueue()
		h.Create(ctx, event.CreateEvent{Object: instance("tpl-a")}, q)
		if got := drain(q); !reflect.DeepEqual(got, []string{"tpl-a"}) {
			t.Fatalf("got %v, want [tpl-a]", got)
		}
	})

	t.Run("retargeting templateRef enqueues both old and new", func(t *testing.T) {
		q := newQueue()
		h.Update(ctx, event.UpdateEvent{
			ObjectOld: instance("tpl-a"),
			ObjectNew: instance("tpl-b"),
		}, q)
		if got := drain(q); !reflect.DeepEqual(got, []string{"tpl-a", "tpl-b"}) {
			t.Fatalf("got %v, want [tpl-a tpl-b]", got)
		}
	})

	t.Run("unchanged templateRef collapses to a single reconcile", func(t *testing.T) {
		q := newQueue()
		h.Update(ctx, event.UpdateEvent{
			ObjectOld: instance("tpl-a"),
			ObjectNew: instance("tpl-a"),
		}, q)
		if got := drain(q); !reflect.DeepEqual(got, []string{"tpl-a"}) {
			t.Fatalf("got %v, want [tpl-a] (deduped)", got)
		}
	})

	t.Run("delete enqueues the templateRef", func(t *testing.T) {
		q := newQueue()
		h.Delete(ctx, event.DeleteEvent{Object: instance("tpl-a")}, q)
		if got := drain(q); !reflect.DeepEqual(got, []string{"tpl-a"}) {
			t.Fatalf("got %v, want [tpl-a]", got)
		}
	})

	t.Run("empty templateRef enqueues nothing", func(t *testing.T) {
		q := newQueue()
		h.Create(ctx, event.CreateEvent{Object: instance("")}, q)
		if got := drain(q); len(got) != 0 {
			t.Fatalf("got %v, want empty", got)
		}
	})
}
