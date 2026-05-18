---
title: Live development (devspace)
description: Hot-reload the operator, server, and web inside the kind cluster.
sidebar:
  order: 2
---

Once the cluster is up (see [local-cluster](/developing/local-cluster/)), `devspace.yaml` in the repo root swaps a running pod with a hot-reload dev image and syncs source files into it. Edits land in <1s for the API + web, ~3s for the operator (Go rebuild via `air`).

## Three dev profiles

`devspace.yaml` declares one `dev:` profile per app:

| Profile | Image | Reload | What it does |
|---|---|---|---|
| `web` | `node:24` | `next dev --port 3000` | Sync `./` (excluding node_modules / .next / dotfiles), `pnpm install --frozen-lockfile`, run dev server |
| `server` | `node:24` | `pnpm dev:server` | Same sync, runs the Hono dev server which restarts on TS changes |
| `operator` | `golang:1.25` | `air` watching `*.go` | Sync `./apps/operator/`, `air` rebuilds + restarts the manager on every save |

All three target the running platform-namespace Deployments — pod selectors are `app: web`, `app: server`, `app: operator` (matching the chart's labels). Devspace patches the existing Deployment so the swap survives a `helm upgrade`.

## The flow

```sh
# Bring the cluster up if you haven't:
./dev/bootstrap-kind.sh

# Pick one (or run all three in separate terminals):
devspace dev --profile operator    # for Go controller work
devspace dev --profile server      # for tRPC / Hono work
devspace dev --profile web         # for Next.js work

# Ctrl-C to stop syncing. The original pod image is restored automatically.
```

The operator profile installs `air` (`go install github.com/air-verse/air@latest`) on first run, cached in the persisted `/go/bin` volume. Subsequent starts skip the install.

## When you change a CRD type

CRDs aren't synced via devspace — they're cluster-scoped Kubernetes resources that need a `kubectl apply` of the regenerated YAML. The flow:

```sh
cd apps/operator
make generate manifests       # regenerate DeepCopy + CRD YAML
kubectl apply -k config/crd   # apply to cluster
# air picks up the Go file changes and rebuilds the manager
```

Don't forget to copy the regenerated CRDs into the chart afterwards — CI fails on drift:

```sh
cp apps/operator/config/crd/bases/* packages/charts/devhub/crds/
```

## Without devspace

You don't need devspace to develop. Either:

- **Run the API + web outside the cluster** with `pnpm dev:server` + `pnpm dev:web`. The web's `next.config.ts` proxies `/api/*` and `/trpc/*` to `process.env.SERVER_URL`; set that to `http://localhost:3000` for the local server. The operator can stay in the cluster — the API talks to it via the K8s apiserver, not directly.
- **Run the operator locally** with `cd apps/operator && go run ./cmd`. It uses `~/.kube/config` and watches CRs in the kind cluster the same way. Useful for stepping through a reconciler in a debugger.

devspace is the most ergonomic option for end-to-end iteration (the in-cluster operator sees real CR events from the in-cluster API server), but isn't required.

## Notes on the devspace.yaml

The repo's `devspace.yaml` also defines a `commands:` block with an `up` command that runs `flux suspend kustomization` before `devspace dev`. That's specific to the original author's GitOps setup — if you're not running Flux, skip it and just run `devspace dev` directly. The dev profiles themselves are Flux-agnostic.
