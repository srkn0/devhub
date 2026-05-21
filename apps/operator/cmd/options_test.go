package main

import (
	"flag"
	"testing"
)

func TestParseFlags_Defaults(t *testing.T) {
	fs := flag.NewFlagSet("test", flag.ContinueOnError)
	opts, zapOpts, err := parseFlags(fs, []string{})
	if err != nil {
		t.Fatalf("parseFlags returned error: %v", err)
	}
	if zapOpts == nil {
		t.Fatal("zapOpts is nil")
	}
	if opts.metricsAddr != "0" {
		t.Errorf("metricsAddr default = %q, want \"0\"", opts.metricsAddr)
	}
	if opts.probeAddr != ":8081" {
		t.Errorf("probeAddr default = %q, want \":8081\"", opts.probeAddr)
	}
	if !opts.enableLeaderElection {
		t.Errorf("enableLeaderElection default = false, want true (safe multi-replica default)")
	}
	if !opts.secureMetrics {
		t.Errorf("secureMetrics default = false, want true")
	}
	if opts.enableHTTP2 {
		t.Errorf("enableHTTP2 default = true, want false (CVE-blocked path)")
	}
}

func TestParseFlags_Overrides(t *testing.T) {
	fs := flag.NewFlagSet("test", flag.ContinueOnError)
	opts, _, err := parseFlags(fs, []string{
		"--leader-elect=false",
		"--routing-config=/etc/devhub/routing.yaml",
		"--metrics-bind-address=:8443",
		"--metrics-secure=false",
		"--enable-http2",
	})
	if err != nil {
		t.Fatalf("parseFlags returned error: %v", err)
	}
	// Default is true; --leader-elect=false must flip it off (local-dev path).
	if opts.enableLeaderElection {
		t.Error("--leader-elect=false not parsed")
	}
	if opts.routingConfigPath != "/etc/devhub/routing.yaml" {
		t.Errorf("routingConfigPath = %q", opts.routingConfigPath)
	}
	if opts.metricsAddr != ":8443" {
		t.Errorf("metricsAddr = %q", opts.metricsAddr)
	}
	if opts.secureMetrics {
		t.Error("--metrics-secure=false not parsed")
	}
	if !opts.enableHTTP2 {
		t.Error("--enable-http2 not parsed")
	}
}

func TestParseFlags_BadFlag(t *testing.T) {
	fs := flag.NewFlagSet("test", flag.ContinueOnError)
	// Silence the flag package's stderr output during the test.
	fs.SetOutput(discard{})
	_, _, err := parseFlags(fs, []string{"--not-a-real-flag"})
	if err == nil {
		t.Fatal("parseFlags accepted unknown flag")
	}
}

type discard struct{}

func (discard) Write(p []byte) (int, error) { return len(p), nil }
