#!/usr/bin/env bash
# Bring up devhub on a local kind cluster, end to end.
#
# Idempotent: re-running is safe — each step short-circuits if its resource
# already exists. Tested on Linux + macOS with kind 0.20+, kubectl 1.30+,
# helm 3.13+.
#
# Usage:
#   ./dev/bootstrap-kind.sh
#   CLUSTER_NAME=foo BASE_DOMAIN=apps.127-0-0-1.sslip.io ./dev/bootstrap-kind.sh
#
# What it does:
#   1. Create a kind cluster with host ports 80/443 forwarded to Traefik's
#      fixed NodePorts 30080/30443.
#   2. Install Gateway API standard-channel CRDs.
#   3. Install Traefik with Gateway API enabled + a Gateway listening on its
#      internal web entryPoint (:8000), exposed to the host on :80.
#   4. helm install devhub against that Gateway.
#   5. Create the retained local PVCs used by DevSpace.
#
# DNS-without-DNS: sslip.io resolves <anything>.apps.127-0-0-1.sslip.io to
# 127.0.0.1, so the wildcard cert / DNS pair you'd need for a real deploy
# Just Works locally.

set -euo pipefail

CLUSTER_NAME="${CLUSTER_NAME:-devhub}"
BASE_DOMAIN="${BASE_DOMAIN:-apps.127-0-0-1.sslip.io}"
DEVHUB_NAMESPACE="${DEVHUB_NAMESPACE:-devhub-operator-system}"
# Empty means latest for the OCI chart. Set CHART_VERSION to pin a release.
CHART_VERSION="${CHART_VERSION:-}"
GATEWAY_API_VERSION="${GATEWAY_API_VERSION:-v1.6.1}"

# Local URLs. Keep every user-facing endpoint derived from BASE_DOMAIN here so
# the Helm configuration and the bootstrap summary cannot drift apart.
DASHBOARD_HOST="app.${BASE_DOMAIN}"
DASHBOARD_URL="http://${DASHBOARD_HOST}"
LOGIN_URL="${DASHBOARD_URL}/login"
ENVIRONMENTS_URL="${DASHBOARD_URL}/environments"
NEW_INSTANCE_URL="${DASHBOARD_URL}/app-instances/new"
ROUTED_RESOURCE_URL_PATTERN="http://<name>-<namespace>.${BASE_DOMAIN}"

log() { printf "\n\033[1;34m==>\033[0m %s\n" "$*"; }

require() {
  command -v "$1" >/dev/null 2>&1 || {
    printf "\033[1;31mERROR:\033[0m '%s' not found in PATH. %s\n" "$1" "$2"
    exit 1
  }
}

require kind   "Install: brew install kind (or go install sigs.k8s.io/kind@latest)"
require kubectl "Install: https://kubernetes.io/docs/tasks/tools/"
require helm   "Install: brew install helm"

# 1. kind cluster
if kind get clusters | grep -q "^${CLUSTER_NAME}$"; then
  log "kind cluster '${CLUSTER_NAME}' already exists — skipping"
else
  log "Creating kind cluster '${CLUSTER_NAME}' with port 80/443 forwarded"
  kind create cluster --name "${CLUSTER_NAME}" --config - <<EOF
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
- role: control-plane
  extraPortMappings:
  - containerPort: 30080
    hostPort: 80
    protocol: TCP
  - containerPort: 30443
    hostPort: 443
    protocol: TCP
EOF
fi

kubectl config use-context "kind-${CLUSTER_NAME}" >/dev/null

# 2. Gateway API CRDs
log "Installing Gateway API CRDs (${GATEWAY_API_VERSION})"
kubectl apply --server-side -f "https://github.com/kubernetes-sigs/gateway-api/releases/download/${GATEWAY_API_VERSION}/experimental-install.yaml" >/dev/null
kubectl wait --for=condition=Established --timeout=60s \
  crd/gatewayclasses.gateway.networking.k8s.io \
  crd/gateways.gateway.networking.k8s.io \
  crd/httproutes.gateway.networking.k8s.io \
  crd/tlsroutes.gateway.networking.k8s.io \
  crd/backendtlspolicies.gateway.networking.k8s.io >/dev/null

# 3. Traefik with Gateway API
log "Installing Traefik with Gateway API support"
helm repo add traefik https://traefik.github.io/charts >/dev/null 2>&1 || true
helm repo update traefik >/dev/null
helm upgrade --install traefik traefik/traefik \
  --namespace traefik --create-namespace \
  --set providers.kubernetesGateway.enabled=true \
  --set service.type=NodePort \
  --set ports.web.nodePort=30080 \
  --set ports.websecure.nodePort=30443

# Helm's --wait can block on the LoadBalancer status in kind even though the
# Traefik pod is already usable. The rollout is the meaningful readiness check
# for this local setup.
kubectl -n traefik rollout status deployment/traefik --timeout=60s >/dev/null

log "Creating Gateway resource"
kubectl apply -n traefik -f - <<EOF
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata:
  name: traefik
spec:
  gatewayClassName: traefik
  listeners:
    - name: web
      # The Gateway listener port must match Traefik's internal web entryPoint.
      # The Service exposes it externally on port 80 / NodePort 30080.
      port: 8000
      protocol: HTTP
      allowedRoutes:
        namespaces:
          from: All
EOF

# 4. devhub
if [[ -n "${CHART_VERSION}" ]]; then
  log "Installing devhub chart version ${CHART_VERSION}"
else
  log "Installing latest devhub chart"
fi
DEVHUB_HELM_ARGS=(upgrade --install devhub "oci://ghcr.io/srkn0/charts/devhub")
if [[ -n "${CHART_VERSION}" ]]; then
  DEVHUB_HELM_ARGS+=(--version "${CHART_VERSION}")
fi
helm "${DEVHUB_HELM_ARGS[@]}" \
  --namespace "${DEVHUB_NAMESPACE}" --create-namespace \
  --set "operator.routing.baseDomain=${BASE_DOMAIN}" \
  --set "operator.routing.http.parentRefs[0].name=traefik" \
  --set "operator.routing.http.parentRefs[0].namespace=traefik" \
  --set "operator.routing.http.parentRefs[0].sectionName=web" \
  --set "web.ingress.enabled=true" \
  --set "web.ingress.host=${DASHBOARD_HOST}" \
  --set "web.ingress.className=traefik" \
  --set "server.config.betterAuthUrl=${DASHBOARD_URL}" \
  --wait --timeout 5m

# 5. DevSpace storage. This is applied after Helm so the target namespace
# exists. The manifest also creates the local-path-retain StorageClass used by
# these PVCs; kind only provides the deletion-on-cluster-teardown `standard`
# class by default.
log "Creating retained local storage for DevSpace"
kubectl apply -f dev/pvcs.yaml >/dev/null

cat <<EOF

\033[1;32m✓ devhub is up.\033[0m

  URLs
    Dashboard:       ${DASHBOARD_URL}
    Login/sign up:   ${LOGIN_URL}
    Environments:    ${ENVIRONMENTS_URL}
    New app:         ${NEW_INSTANCE_URL}
    Apps/workspaces: ${ROUTED_RESOURCE_URL_PATTERN}

  Cluster
    Namespace:       ${DEVHUB_NAMESPACE}
    Context:         kind-${CLUSTER_NAME}

  Verify:     kubectl -n ${DEVHUB_NAMESPACE} get pods
  Logs:       kubectl -n ${DEVHUB_NAMESPACE} logs -l app=server -f
  Teardown:   kind delete cluster --name ${CLUSTER_NAME}

The first account you sign up with becomes the platform admin.
EOF
