// Package seed contains routines run once on operator startup to ensure
// baseline cluster state exists.
package seed

import (
	"context"
	"errors"
	"sort"

	"github.com/go-logr/logr"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"sigs.k8s.io/controller-runtime/pkg/client"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	"github.com/srkn0/devhub-operator/internal/templates"
)

// builtinTemplateInfo describes the UI-facing fields seeded for each preset.
// PresetMeta in internal/templates/builtin.go provides the technical bits
// (NeedsPassword / ExposeHttpPort); this map fills in display copy.
type builtinTemplateInfo struct {
	displayName string
	description string
}

var builtinMeta = map[string]builtinTemplateInfo{
	"postgres": {
		displayName: "PostgreSQL",
		description: "Stable Postgres with persistent storage and auto-generated credentials. Reach it via DATABASE_URL.",
	},
	"mysql": {
		displayName: "MySQL",
		description: "MySQL 8 with persistent storage and a root password. Reach it via DATABASE_URL.",
	},
	"mongodb": {
		displayName: "MongoDB",
		description: "MongoDB 7 with persistent storage and root credentials. Reach it via MONGODB_URL.",
	},
	"redis": {
		displayName: "Redis",
		description: "Standalone Redis 7. No auth; in-cluster only.",
	},
	"nats": {
		displayName: "NATS",
		description: "Lightweight messaging. Monitoring endpoint exposed on /; clients reach it via in-cluster DNS.",
	},
	"rabbitmq": {
		displayName: "RabbitMQ",
		description: "AMQP broker with the management UI auto-exposed. Reach it via RABBITMQ_URL.",
	},
	"elasticsearch": {
		displayName: "Elasticsearch",
		description: "Single-node Elasticsearch 8 with the REST API exposed at /.",
	},
	"minio": {
		displayName: "MinIO",
		description: "S3-compatible storage. Console exposed at /; clients reach the S3 API via in-cluster DNS.",
	},
}

// BuiltinTemplates ensures one AppTemplate CR exists per builtin preset. Idempotent:
// if a template already exists it is left untouched so admin edits stick.
func BuiltinTemplates(ctx context.Context, c client.Client, log logr.Logger) error {
	presetNames := make([]string, 0, len(templates.Presets))
	for name := range templates.Presets {
		presetNames = append(presetNames, name)
	}
	sort.Strings(presetNames)

	var errs []error
	for _, preset := range presetNames {
		meta := templates.Presets[preset]
		info, ok := builtinMeta[preset]
		if !ok {
			info = builtinTemplateInfo{displayName: preset, description: ""}
		}

		// AppTemplate is cluster-scoped; the CR name matches the preset.
		existing := &devhubv1alpha1.AppTemplate{}
		err := c.Get(ctx, types.NamespacedName{Name: preset}, existing)
		if err == nil {
			log.V(1).Info("builtin template already present, leaving as-is", "preset", preset)
			continue
		}
		if !apierrors.IsNotFound(err) {
			errs = append(errs, err)
			continue
		}

		tpl := &devhubv1alpha1.AppTemplate{
			ObjectMeta: metav1.ObjectMeta{
				Name: preset,
				Labels: map[string]string{
					"app.kubernetes.io/managed-by": "devhub-operator",
					"devhub.srkn.me/builtin":       "true",
				},
			},
			Spec: devhubv1alpha1.AppTemplateSpec{
				DisplayName:   info.displayName,
				Description:   info.description,
				NeedsPassword: meta.NeedsPassword,
				Source: devhubv1alpha1.AppTemplateSource{
					Builtin: &devhubv1alpha1.BuiltinSource{Preset: preset},
				},
			},
		}
		if meta.ExposeHttpPort > 0 {
			port := meta.ExposeHttpPort
			tpl.Spec.Expose = &devhubv1alpha1.ExposeSpec{HttpPort: &port}
		}

		if err := c.Create(ctx, tpl); err != nil {
			// Lost a race with another controller replica — treat as success.
			if apierrors.IsAlreadyExists(err) {
				continue
			}
			errs = append(errs, err)
			continue
		}
		log.Info("seeded builtin template", "preset", preset)
	}

	if len(errs) > 0 {
		return errors.Join(errs...)
	}
	return nil
}
