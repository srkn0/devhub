---
title: Local cluster (kind)
description: From `git clone` to a working dashboard at apps.127-0-0-1.sslip.io in under 15 minutes.
sidebar:
  order: 1
---

The full platform (operator + API + web + bundled Postgres + Gateway-routed apps) runs locally on a single-node kind cluster. The path below uses **sslip.io** so you don't need a real domain, and **Traefik with Gateway API** as the ingress (k3s ships this; kind doesn't — we install it).

The repo ships a single script that does the cluster-side prerequisites. Anyone with Docker + kind + helm + kubectl should reach a working dashboard at `http://app.apps.127-0-0-1.sslip.io` in under 15 minutes.

## Prerequisites

| Tool | Why | Install |
|---|---|---|
| Docker (or Podman) | kind runs nodes as containers | https://docs.docker.com/engine/install/ |
| `kind` ≥ 0.20 | the cluster | `brew install kind` / `go install sigs.k8s.io/kind@latest` |
| `kubectl` | obvious | `brew install kubectl` |
| `helm` ≥ 3.13 | OCI chart install | `brew install helm` |
| `pnpm` | only if you'll also run `devspace dev` against the cluster | `brew install pnpm` |

## What the script does

`dev/bootstrap-kind.sh` (in the repo root) runs idempotent steps:

1. **Create a kind cluster** named `devhub` with hostPort mappings for 80 / 443 so traffic from `localhost` reaches the cluster's Traefik service.
2. **Install Gateway API standard-channel CRDs** from the upstream release manifest.
3. **Install Traefik** via Helm with `providers.kubernetesGateway.enabled=true` and a `Gateway` that listens on HTTP, with `allowedRoutes.namespaces.from: All` so the operator can attach `HTTPRoute` resources from any tenant namespace.
4. **Install devhub** from the published OCI chart, configured to use `apps.127-0-0-1.sslip.io` as the wildcard base domain and pointing routing at the Traefik Gateway.

It's safe to re-run. Each step short-circuits if its resource already exists.

## The script

```bash
#!/usr/bin/env bash
# See dev/bootstrap-kind.sh in the repo for the full version.

set -euo pipefail

CLUSTER_NAME="${CLUSTER_NAME:-devhub}"
BASE_DOMAIN="${BASE_DOMAIN:-apps.127-0-0-1.sslip.io}"

# 1. kind cluster with hostPort mappings
if ! kind get clusters | grep -q "^${CLUSTER_NAME}$"; then
  cat <<EOF | kind create cluster --name "${CLUSTER_NAME}" --config -
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
- role: control-plane
  extraPortMappings:
  - containerPort: 80
    hostPort: 80
    protocol: TCP
  - containerPort: 443
    hostPort: 443
    protocol: TCP
EOF
fi

# 2. Gateway API CRDs
kubectl apply -f https://github.com/kubernetes-sigs/gateway-api/releases/download/v1.2.0/standard-install.yaml

# 3. Traefik with Gateway API
helm repo add traefik https://traefik.github.io/charts >/dev/null
helm repo update traefik >/dev/null
helm upgrade --install traefik traefik/traefik \
  --namespace traefik --create-namespace \
  --set providers.kubernetesGateway.enabled=true \
  --set service.type=NodePort \
  --set ports.web.nodePort=30080 \
  --set ports.websecure.nodePort=30443

# Pre-create the Gateway that devhub's HTTPRoutes will attach to
kubectl apply -n traefik -f - <<EOF
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: traefik
spec:
  gatewayClassName: traefik
  listeners:
    - name: web
      port: 80
      protocol: HTTP
      allowedRoutes:
        namespaces:
          from: All
EOF

# 4. devhub
helm upgrade --install devhub oci://ghcr.io/srkn0/charts/devhub \
  --namespace devhub-operator-system --create-namespace \
  --set "operator.routing.baseDomain=${BASE_DOMAIN}" \
  --set "operator.routing.http.parentRefs[0].name=traefik" \
  --set "operator.routing.http.parentRefs[0].namespace=traefik" \
  --set "operator.routing.http.parentRefs[0].sectionName=web" \
  --set "web.ingress.enabled=true" \
  --set "web.ingress.host=app.${BASE_DOMAIN}" \
  --set "web.ingress.className=traefik" \
  --set "server.config.betterAuthUrl=http://app.${BASE_DOMAIN}"

echo "Done — visit http://app.${BASE_DOMAIN}"
```

## Verifying

```sh
kubectl get pods -A
# All four should be Running:
#   devhub-operator-system  devhub-operator-...     1/1   Running
#   devhub-operator-system  devhub-server-...       1/1   Running
#   devhub-operator-system  devhub-web-...          1/1   Running
#   devhub-operator-system  devhub-postgres-...     1/1   Running

open http://app.apps.127-0-0-1.sslip.io
# → Sign-in screen. First user becomes platform-admin.
```

Create your first environment from `/environments`, then deploy an app from `/instances/new`. The URL the operator assigns will look like `postgres-alice.apps.127-0-0-1.sslip.io` — resolves to 127.0.0.1 via sslip.io and lands on the kind node's port 80, where Traefik routes it back into the tenant namespace.

## Why sslip.io

DNS-without-DNS. `<anything>.apps.127-0-0-1.sslip.io` resolves to `127.0.0.1` — and the wildcard `*.apps.127-0-0-1.sslip.io` works the same way. No `/etc/hosts` edits, no domain purchase, no DNS provider integration. Switch `BASE_DOMAIN` to your real wildcard host when moving off localhost.

## Teardown

```sh
kind delete cluster --name devhub
```

One command, every resource gone (cluster, PVs, namespaces, the lot).
