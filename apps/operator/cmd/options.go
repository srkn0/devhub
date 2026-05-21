package main

import (
	"crypto/tls"
	"flag"
	"fmt"
	"path/filepath"

	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/certwatcher"
	"sigs.k8s.io/controller-runtime/pkg/log/zap"
	"sigs.k8s.io/controller-runtime/pkg/manager"
	"sigs.k8s.io/controller-runtime/pkg/metrics/filters"
	metricsserver "sigs.k8s.io/controller-runtime/pkg/metrics/server"
	"sigs.k8s.io/controller-runtime/pkg/webhook"

	"github.com/srkn0/devhub-operator/internal/routing"
)

// runtimeOpts is the bag of values parsed from flags. Plain struct (not the
// controller-runtime ctrl.Options) so it's easy to test the flag layer
// independent of manager construction.
type runtimeOpts struct {
	metricsAddr          string
	probeAddr            string
	enableLeaderElection bool
	secureMetrics        bool
	enableHTTP2          bool
	routingConfigPath    string

	metricsCertPath, metricsCertName, metricsCertKey string
	webhookCertPath, webhookCertName, webhookCertKey string
}

// parseFlags wires up flags, binds zap options, and parses. Takes the
// FlagSet + args explicitly (rather than touching the package-level
// flag.CommandLine + os.Args) so a unit test can drive a fresh FlagSet
// without inheriting state from other tests.
func parseFlags(fs *flag.FlagSet, args []string) (runtimeOpts, *zap.Options, error) {
	var o runtimeOpts
	fs.StringVar(&o.metricsAddr, "metrics-bind-address", "0",
		"The address the metrics endpoint binds to. "+
			"Use :8443 for HTTPS or :8080 for HTTP, or leave as 0 to disable the metrics service.")
	fs.StringVar(&o.probeAddr, "health-probe-bind-address", ":8081",
		"The address the probe endpoint binds to.")
	fs.StringVar(&o.routingConfigPath, "routing-config", "",
		"Path to the routing config YAML file. When empty, auto-exposure via Gateway API is disabled.")
	fs.BoolVar(&o.enableLeaderElection, "leader-elect", true,
		"Enable leader election for controller manager. "+
			"Ensures only one active controller manager across replicas. "+
			"Defaults to true (safe for multi-replica deployments); "+
			"pass --leader-elect=false for single-process local development.")
	fs.BoolVar(&o.secureMetrics, "metrics-secure", true,
		"If set, the metrics endpoint is served securely via HTTPS. Use --metrics-secure=false to use HTTP instead.")
	fs.StringVar(&o.webhookCertPath, "webhook-cert-path", "",
		"The directory that contains the webhook certificate.")
	fs.StringVar(&o.webhookCertName, "webhook-cert-name", "tls.crt",
		"The name of the webhook certificate file.")
	fs.StringVar(&o.webhookCertKey, "webhook-cert-key", "tls.key",
		"The name of the webhook key file.")
	fs.StringVar(&o.metricsCertPath, "metrics-cert-path", "",
		"The directory that contains the metrics server certificate.")
	fs.StringVar(&o.metricsCertName, "metrics-cert-name", "tls.crt",
		"The name of the metrics server certificate file.")
	fs.StringVar(&o.metricsCertKey, "metrics-cert-key", "tls.key",
		"The name of the metrics server key file.")
	fs.BoolVar(&o.enableHTTP2, "enable-http2", false,
		"If set, HTTP/2 will be enabled for the metrics and webhook servers.")

	zapOpts := &zap.Options{Development: true}
	zapOpts.BindFlags(fs)
	if err := fs.Parse(args); err != nil {
		return runtimeOpts{}, nil, err
	}
	return o, zapOpts, nil
}

// loadRoutingConfig returns nil when no path was supplied (auto-exposure is
// then disabled). Errors load the manager's startup.
func loadRoutingConfig(path string) (*routing.Config, error) {
	if path == "" {
		setupLog.Info("routing config disabled; auto-exposure via Gateway API will not run")
		return nil, nil
	}
	cfg, err := routing.Load(path)
	if err != nil {
		return nil, fmt.Errorf("load routing config: %w", err)
	}
	setupLog.Info("routing config loaded",
		"baseDomain", cfg.BaseDomain, "hostnameTemplate", cfg.HostnameTemplate)
	return cfg, nil
}

// buildManagerOptions builds the ctrl.Options used by ctrl.NewManager from
// the parsed flags. Returns any certificate watchers that need to be Added
// to the manager after it's constructed (so they share the manager's signal
// handler and shutdown path).
//
// Disables HTTP/2 by default to avoid GHSA-qppj-fm5r-hxr3 / GHSA-4374-p667-p6c8.
func buildManagerOptions(o runtimeOpts) (manager.Options, []manager.Runnable, error) {
	var tlsOpts []func(*tls.Config)
	if !o.enableHTTP2 {
		tlsOpts = append(tlsOpts, func(c *tls.Config) {
			setupLog.Info("disabling http/2")
			c.NextProtos = []string{"http/1.1"}
		})
	}

	var watchers []manager.Runnable
	webhookTLSOpts := tlsOpts
	if o.webhookCertPath != "" {
		setupLog.Info("Initializing webhook certificate watcher",
			"path", o.webhookCertPath, "name", o.webhookCertName, "key", o.webhookCertKey)
		w, err := certwatcher.New(
			filepath.Join(o.webhookCertPath, o.webhookCertName),
			filepath.Join(o.webhookCertPath, o.webhookCertKey),
		)
		if err != nil {
			return manager.Options{}, nil, fmt.Errorf("webhook cert watcher: %w", err)
		}
		watchers = append(watchers, w)
		webhookTLSOpts = append(webhookTLSOpts, func(c *tls.Config) {
			c.GetCertificate = w.GetCertificate
		})
	}

	metricsOpts := metricsserver.Options{
		BindAddress:   o.metricsAddr,
		SecureServing: o.secureMetrics,
		TLSOpts:       tlsOpts,
	}
	if o.secureMetrics {
		// authn/authz on the metrics endpoint — RBAC in config/rbac/.
		metricsOpts.FilterProvider = filters.WithAuthenticationAndAuthorization
	}
	if o.metricsCertPath != "" {
		setupLog.Info("Initializing metrics certificate watcher",
			"path", o.metricsCertPath, "name", o.metricsCertName, "key", o.metricsCertKey)
		w, err := certwatcher.New(
			filepath.Join(o.metricsCertPath, o.metricsCertName),
			filepath.Join(o.metricsCertPath, o.metricsCertKey),
		)
		if err != nil {
			return manager.Options{}, nil, fmt.Errorf("metrics cert watcher: %w", err)
		}
		watchers = append(watchers, w)
		metricsOpts.TLSOpts = append(metricsOpts.TLSOpts, func(c *tls.Config) {
			c.GetCertificate = w.GetCertificate
		})
	}

	return manager.Options{
		Metrics:                metricsOpts,
		WebhookServer:          webhook.NewServer(webhook.Options{TLSOpts: webhookTLSOpts}),
		HealthProbeBindAddress: o.probeAddr,
		LeaderElection:         o.enableLeaderElection,
		LeaderElectionID:       "78b4f024.srkn.me",
	}, watchers, nil
}

// Keep ctrl import used.
var _ = ctrl.SetupSignalHandler
