package main

import (
	"context"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/util/wait"
	"k8s.io/client-go/util/retry"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"

	"github.com/srkn0/devhub-operator/internal/seed"
)

// seedRunnable ensures the builtin AppTemplate CRs exist. It runs once on
// every operator startup (idempotent: already-present templates are left
// alone) after the manager's cache is initialised. NeedLeaderElection
// returns true so non-leader replicas skip seeding entirely — without that
// guard, every replica races to Create() the same CR and the losers log
// AlreadyExists errors on every boot.
//
// Unlike the previous implementation, errors are surfaced via the manager's
// Add() error path with bounded retry. Silent log-and-continue was hiding
// transient failures (RBAC misconfig, API server hiccup) that left the
// builtin catalogue partially-populated forever.
type seedRunnable struct {
	client client.Client
}

func newSeedRunnable(c client.Client) seedRunnable { return seedRunnable{client: c} }

// Start retries seeding with exponential backoff before giving up. We treat
// IsAlreadyExists as benign (a sibling replica may have raced us); everything
// else gets backoff.
func (r seedRunnable) Start(ctx context.Context) error {
	log := ctrl.Log.WithName("seed")
	backoff := wait.Backoff{
		Duration: 5 * time.Second,
		Factor:   2,
		Steps:    5,
		Cap:      time.Minute,
	}
	err := retry.OnError(backoff,
		func(err error) bool { return !apierrors.IsAlreadyExists(err) },
		func() error {
			return seed.BuiltinTemplates(ctx, r.client, log)
		})
	if err != nil {
		log.Error(err, "seeding builtin templates failed after retries; some presets may be missing from the catalogue")
		return err
	}
	return nil
}

// NeedLeaderElection ties the runnable's lifecycle to the leader lease.
// Non-leader replicas skip the seed entirely.
func (r seedRunnable) NeedLeaderElection() bool { return true }
