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
#   1. Create a kind cluster with port 80/443 forwarded from the host.
#   2. Install Gateway API standard-channel CRDs.
#   3. Install Traefik with Gateway API enabled + a Gateway listening on :80
#      that accepts HTTPRoutes from any namespace.
#   4. helm install devhub against that Gateway.
#
# DNS-without-DNS: sslip.io resolves <anything>.apps.127-0-0-1.sslip.io to
# 127.0.0.1, so the wildcard cert / DNS pair you'd need for a real deploy
# Just Works locally.

set -euo pipefail

CLUSTER_NAME="${CLUSTER_NAME:-devhub}"
BASE_DOMAIN="${BASE_DOMAIN:-apps.127-0-0-1.sslip.io}"
DEVHUB_NAMESPACE="${DEVHUB_NAMESPACE:-devhub-operator-system}"
CHART_VERSION="${CHART_VERSION:-0.5.0}"
GATEWAY_API_VERSION="${GATEWAY_API_VERSION:-v1.2.0}"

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
  - containerPort: 80
    hostPort: 80
    protocol: TCP
  - containerPort: 443
    hostPort: 443
    protocol: TCP
EOF
fi

kubectl config use-context "kind-${CLUSTER_NAME}" >/dev/null

# 2. Gateway API CRDs
log "Installing Gateway API CRDs (${GATEWAY_API_VERSION})"
kubectl apply -f "https://github.com/kubernetes-sigs/gateway-api/releases/download/${GATEWAY_API_VERSION}/standard-install.yaml" >/dev/null

# 3. Traefik with Gateway API
log "Installing Traefik with Gateway API support"
helm repo add traefik https://traefik.github.io/charts >/dev/null 2>&1 || true
helm repo update traefik >/dev/null
helm upgrade --install traefik traefik/traefik \
  --namespace traefik --create-namespace \
  --set providers.kubernetesGateway.enabled=true \
  --set service.type=NodePort \
  --set ports.web.nodePort=30080 \
  --set ports.websecure.nodePort=30443 \
  --wait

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
      port: 80
      protocol: HTTP
      allowedRoutes:
        namespaces:
          from: All
EOF

# 4. devhub
log "Installing devhub from oci://ghcr.io/srkn0/charts/devhub:${CHART_VERSION}"
helm upgrade --install devhub "oci://ghcr.io/srkn0/charts/devhub" \
  --version "${CHART_VERSION}" \
  --namespace "${DEVHUB_NAMESPACE}" --create-namespace \
  --set "operator.routing.baseDomain=${BASE_DOMAIN}" \
  --set "operator.routing.http.parentRefs[0].name=traefik" \
  --set "operator.routing.http.parentRefs[0].namespace=traefik" \
  --set "operator.routing.http.parentRefs[0].sectionName=web" \
  --set "web.ingress.enabled=true" \
  --set "web.ingress.host=app.${BASE_DOMAIN}" \
  --set "web.ingress.className=traefik" \
  --set "server.config.betterAuthUrl=http://app.${BASE_DOMAIN}" \
  --wait --timeout 5m

cat <<EOF

\033[1;32m✓ devhub is up.\033[0m

  Dashboard:  http://app.${BASE_DOMAIN}
  Namespace:  ${DEVHUB_NAMESPACE}
  Cluster:    kind-${CLUSTER_NAME}

  Verify:     kubectl -n ${DEVHUB_NAMESPACE} get pods
  Logs:       kubectl -n ${DEVHUB_NAMESPACE} logs -l app=server -f
  Teardown:   kind delete cluster --name ${CLUSTER_NAME}

The first account you sign up with becomes the platform admin.
EOF
