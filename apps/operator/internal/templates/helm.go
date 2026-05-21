package templates

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"helm.sh/helm/v3/pkg/action"
	"helm.sh/helm/v3/pkg/chart/loader"
	"helm.sh/helm/v3/pkg/chartutil"
	helmcli "helm.sh/helm/v3/pkg/cli"
	"helm.sh/helm/v3/pkg/registry"
	"helm.sh/helm/v3/pkg/storage/driver"
	"k8s.io/apimachinery/pkg/api/meta"
	"k8s.io/client-go/discovery"
	"k8s.io/client-go/discovery/cached/memory"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/restmapper"
	"k8s.io/client-go/tools/clientcmd"
	clientcmdapi "k8s.io/client-go/tools/clientcmd/api"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
)

// IsReleaseNotFound reports whether err signals a missing Helm release. Used
// to make uninstall idempotent — re-running uninstall on a release that's
// already gone is benign and must not block finalizer removal.
func IsReleaseNotFound(err error) bool {
	return errors.Is(err, driver.ErrReleaseNotFound)
}

// boundedConfig returns a shallow copy of restCfg whose per-call Timeout is
// bounded by ctx's deadline (if any). This is the only mechanism by which we
// can propagate the caller's deadline into Helm — the helm v3 action API does
// not accept a context. Individual API calls helm makes will respect the
// timeout; the overall Run() may still take slightly longer if it's between
// API calls when cancellation fires, but in practice it's close.
func boundedConfig(ctx context.Context, restCfg *rest.Config) *rest.Config {
	cfg := *restCfg
	if deadline, ok := ctx.Deadline(); ok {
		remaining := time.Until(deadline)
		if remaining > 0 {
			cfg.Timeout = remaining
		}
	}
	return &cfg
}

type restClientGetter struct {
	config    *rest.Config
	namespace string
}

func (r *restClientGetter) ToRESTConfig() (*rest.Config, error) {
	return r.config, nil
}

func (r *restClientGetter) ToDiscoveryClient() (discovery.CachedDiscoveryInterface, error) {
	dc, err := discovery.NewDiscoveryClientForConfig(r.config)
	if err != nil {
		return nil, err
	}
	return memory.NewMemCacheClient(dc), nil
}

func (r *restClientGetter) ToRESTMapper() (meta.RESTMapper, error) {
	dc, err := r.ToDiscoveryClient()
	if err != nil {
		return nil, err
	}
	return restmapper.NewDeferredDiscoveryRESTMapper(dc), nil
}

func (r *restClientGetter) ToRawKubeConfigLoader() clientcmd.ClientConfig {
	loadingRules := clientcmd.NewDefaultClientConfigLoadingRules()
	// Pin the namespace via a context override. Without this, helm's
	// resource builder calls .DefaultNamespace() and gets whatever
	// kubeconfig/clientcmd thinks is "current" — which inside the
	// operator pod resolves to the operator's own namespace, not the
	// tenant's. Templates in the chart that omit metadata.namespace
	// would then land in devhub-operator-system instead of the tenant
	// namespace and fail RBAC (or worse, pollute the operator namespace).
	configOverrides := &clientcmd.ConfigOverrides{
		Context: clientcmdapi.Context{Namespace: r.namespace},
	}
	return clientcmd.NewNonInteractiveDeferredLoadingClientConfig(loadingRules, configOverrides)
}

func newActionConfig(restCfg *rest.Config, namespace string) (*action.Configuration, error) {
	getter := &restClientGetter{config: restCfg, namespace: namespace}
	cfg := &action.Configuration{}
	if err := cfg.Init(getter, namespace, "secret", func(format string, v ...interface{}) {}); err != nil {
		return nil, err
	}
	// OCI pulls require a registry client. NewClient() is anonymous —
	// fine for public registries (ghcr.io, public Docker Hub). Private
	// registries would need a separate login flow we don't support yet.
	regClient, err := registry.NewClient()
	if err != nil {
		return nil, fmt.Errorf("helm registry client: %w", err)
	}
	cfg.RegistryClient = regClient
	return cfg, nil
}

// resolveChartRef computes the chartRef + RepoURL pair to hand Helm's
// LocateChart. The two helm flavours need opposite plumbing:
//
//   - Classic HTTP(S) repo: chartRef is JUST the chart name, and the
//     repo URL goes on ChartPathOptions.RepoURL. Helm fetches index.yaml
//     from the repo, looks up the chart's actual tarball URL, downloads.
//     Concatenating "<repo>/<chart>" and passing that as chartRef makes
//     Helm GET it as a direct tarball URL and 404 — which is the bug
//     this function exists to avoid.
//
//   - OCI: chartRef is the full oci:// URL (RepoURL stays empty). If the
//     user already embedded the chart name in the URL, src.Chart is
//     optional; if not, we append it.
func resolveChartRef(repo, chart string) (chartRef, repoURL string) {
	if strings.HasPrefix(repo, "oci://") {
		if chart == "" {
			return repo, ""
		}
		return strings.TrimSuffix(repo, "/") + "/" + chart, ""
	}
	return chart, repo
}

// helmMaxHistory caps how many superseded release revisions Helm keeps as
// Secrets. The Helm SDK (unlike the CLI) defaults to keeping ALL revisions —
// without this every upgrade leaks one more sh.helm.release Secret forever.
const helmMaxHistory = 3

// HelmSourceHash returns a stable hash of the inputs that determine a Helm
// release's content. reconcileHelm compares it against a stored annotation to
// skip redundant `helm upgrade` calls — without that gate every reconcile
// (including the 15s readiness requeue) bumps the release revision.
func HelmSourceHash(src *devhubv1alpha1.HelmSource) string {
	h := sha256.New()
	for _, field := range []string{src.Repo, src.Chart, src.Version, src.Values} {
		h.Write([]byte(field))
		h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))
}

// HelmInstallOrUpgrade installs a Helm release if it doesn't exist, or
// upgrades it if it does. ctx bounds individual API calls via boundedConfig.
func HelmInstallOrUpgrade(ctx context.Context, restCfg *rest.Config, namespace, releaseName string, src *devhubv1alpha1.HelmSource) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	settings := helmcli.New()
	settings.SetNamespace(namespace)

	cfg, err := newActionConfig(boundedConfig(ctx, restCfg), namespace)
	if err != nil {
		return fmt.Errorf("helm config: %w", err)
	}

	var vals map[string]interface{}
	if src.Values != "" {
		parsed, err := chartutil.ReadValues([]byte(src.Values))
		if err != nil {
			return fmt.Errorf("helm values yaml: %w", err)
		}
		vals = parsed.AsMap()
	}

	chartRef, repoURL := resolveChartRef(src.Repo, src.Chart)

	histClient := action.NewHistory(cfg)
	histClient.Max = 1
	_, histErr := histClient.Run(releaseName)
	releaseExists := histErr == nil

	if releaseExists {
		client := action.NewUpgrade(cfg)
		client.Namespace = namespace
		client.MaxHistory = helmMaxHistory
		client.ChartPathOptions.RepoURL = repoURL
		if src.Version != "" {
			client.Version = src.Version
		}
		cp, err := client.ChartPathOptions.LocateChart(chartRef, settings)
		if err != nil {
			return fmt.Errorf("locate chart: %w", err)
		}
		chrt, err := loader.Load(cp)
		if err != nil {
			return fmt.Errorf("load chart: %w", err)
		}
		if _, err := client.Run(releaseName, chrt, vals); err != nil {
			return fmt.Errorf("helm upgrade: %w", err)
		}
	} else {
		client := action.NewInstall(cfg)
		client.ReleaseName = releaseName
		client.Namespace = namespace
		client.CreateNamespace = false
		client.ChartPathOptions.RepoURL = repoURL
		if src.Version != "" {
			client.Version = src.Version
		}
		cp, err := client.ChartPathOptions.LocateChart(chartRef, settings)
		if err != nil {
			return fmt.Errorf("locate chart: %w", err)
		}
		chrt, err := loader.Load(cp)
		if err != nil {
			return fmt.Errorf("load chart: %w", err)
		}
		if _, err := client.Run(chrt, vals); err != nil {
			return fmt.Errorf("helm install: %w", err)
		}
	}
	return nil
}

// HelmUninstall removes a Helm release. Caller-bounded via ctx.
func HelmUninstall(ctx context.Context, restCfg *rest.Config, namespace, releaseName string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	cfg, err := newActionConfig(boundedConfig(ctx, restCfg), namespace)
	if err != nil {
		return fmt.Errorf("helm config: %w", err)
	}
	client := action.NewUninstall(cfg)
	_, err = client.Run(releaseName)
	if err != nil {
		return fmt.Errorf("helm uninstall: %w", err)
	}
	return nil
}

// HelmReleaseReady returns true if the named Helm release is in "deployed"
// status. Caller-bounded via ctx.
func HelmReleaseReady(ctx context.Context, restCfg *rest.Config, namespace, releaseName string) (bool, error) {
	if err := ctx.Err(); err != nil {
		return false, err
	}
	cfg, err := newActionConfig(boundedConfig(ctx, restCfg), namespace)
	if err != nil {
		return false, fmt.Errorf("helm config: %w", err)
	}
	client := action.NewStatus(cfg)
	rel, err := client.Run(releaseName)
	if err != nil {
		return false, err
	}
	return rel.Info.Status == "deployed", nil
}
