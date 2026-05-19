package templates

import "testing"

func TestResolveChartRef(t *testing.T) {
	cases := []struct {
		name        string
		repo        string
		chart       string
		wantRef     string
		wantRepoURL string
	}{
		{
			name:        "classic HTTP repo splits chart out for RepoURL lookup",
			repo:        "https://stefanprodan.github.io/podinfo",
			chart:       "podinfo",
			wantRef:     "podinfo",
			wantRepoURL: "https://stefanprodan.github.io/podinfo",
		},
		{
			name:        "classic HTTPS repo with sub-path",
			repo:        "https://matheusfm.dev/charts",
			chart:       "httpbin",
			wantRef:     "httpbin",
			wantRepoURL: "https://matheusfm.dev/charts",
		},
		{
			name:        "OCI repo with chart name appended",
			repo:        "oci://ghcr.io/stefanprodan/charts",
			chart:       "podinfo",
			wantRef:     "oci://ghcr.io/stefanprodan/charts/podinfo",
			wantRepoURL: "",
		},
		{
			name:        "OCI repo with trailing slash trims correctly",
			repo:        "oci://ghcr.io/stefanprodan/charts/",
			chart:       "podinfo",
			wantRef:     "oci://ghcr.io/stefanprodan/charts/podinfo",
			wantRepoURL: "",
		},
		{
			name:        "OCI repo with chart embedded in URL, blank chart field",
			repo:        "oci://ghcr.io/stefanprodan/charts/podinfo",
			chart:       "",
			wantRef:     "oci://ghcr.io/stefanprodan/charts/podinfo",
			wantRepoURL: "",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ref, repoURL := resolveChartRef(tc.repo, tc.chart)
			if ref != tc.wantRef {
				t.Errorf("chartRef = %q, want %q", ref, tc.wantRef)
			}
			if repoURL != tc.wantRepoURL {
				t.Errorf("repoURL = %q, want %q", repoURL, tc.wantRepoURL)
			}
		})
	}
}
