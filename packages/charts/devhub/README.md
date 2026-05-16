# devhub Helm Chart

Installs the devhub operator: CRDs, RBAC, and the controller manager. The
operator auto-provisions developer namespaces, deploys backing services from a
template catalog, and runs code-server workspaces — exposing each via Gateway
API routes that you configure with your existing infrastructure.

## What this chart does **not** do

The chart is deliberately **BYO** ("bring your own") for cluster networking:

- **Gateway**: you must already have a `Gateway` resource. The operator only
  creates `HTTPRoute` / `TCPRoute` resources that attach to it via `parentRefs`.
- **TLS certificate**: the chart does not create `Certificate`, `ClusterIssuer`,
  or TLS `Secret` resources. Use whatever source you prefer — cert-manager
  DNS-01 for wildcards, pre-provisioned wildcard secrets from your corporate
  CA, ACME-via-LB, external-secrets, etc. Whatever your Gateway listener
  terminates is what users get.

This keeps the chart minimal and works with any TLS strategy your team already
has — no required cert-manager dependency, no DNS provider lock-in.

## Prerequisites

1. Kubernetes ≥ 1.29 with the Gateway API CRDs installed (v1 for HTTPRoute;
   v1alpha2 for TCPRoute if you intend to expose TCP backing services).
2. A Gateway resource provisioned by an admin, with:
   - A TLS-terminating listener (port 443 typically) for HTTPRoute.
   - `allowedRoutes.namespaces.from: Selector` matching label
     `devhub.srkn.me/dev-namespace: "true"` (so routes in dev namespaces can
     attach).
   - Optionally, additional TCP listeners (one per port) for TCPRoute. Each
     listener should also allow the dev-namespace selector.
The dev-namespace NetworkPolicy is **egress-only** (restricts what dev pods
can reach: DNS + outbound HTTPS + same-namespace pod-to-pod). Ingress is
unrestricted, so no label or NetworkPolicy tweak is needed on the Gateway's
namespace for Traefik/Envoy/etc. to reach workspace and app pods.

## TLS strategy examples

The chart consumes a Gateway listener. **How** that listener gets a TLS
certificate is your call. A few common patterns:

### A) Pre-provisioned wildcard (any source)

Wildcard cert (`*.apps.example.com`) already in a Secret. Reference it directly
from your Gateway listener:

```yaml
listeners:
  - name: https
    port: 443
    protocol: HTTPS
    tls:
      mode: Terminate
      certificateRefs:
        - kind: Secret
          name: wildcard-tls
          namespace: <gateway-ns>
    allowedRoutes:
      namespaces:
        from: Selector
        selector:
          matchLabels:
            devhub.srkn.me/dev-namespace: "true"
```

### B) cert-manager DNS-01 wildcard

Wildcard certs require DNS-01 (HTTP-01 doesn't issue wildcards). You provide a
`ClusterIssuer` for your DNS provider (Route53, Cloudflare, Azure DNS, etc.)
and a `Certificate` resource:

```yaml
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: wildcard-tls
  namespace: <gateway-ns>
spec:
  secretName: wildcard-tls
  issuerRef:
    name: letsencrypt-dns-production
    kind: ClusterIssuer
  dnsNames:
    - "*.apps.example.com"
    - "apps.example.com"
```

### C) Upstream TLS termination

If your Gateway is fronted by an external load balancer that terminates TLS,
the Gateway listener can be plain HTTP — but pay attention to redirect /
cookie domain behavior in your apps.

## Installation

```bash
helm upgrade --install devhub packages/charts/devhub \
  --namespace devhub-system --create-namespace \
  --set routing.baseDomain=apps.example.com \
  --set 'routing.http.parentRefs[0].name=traefik-gateway' \
  --set 'routing.http.parentRefs[0].namespace=traefik' \
  --set 'routing.http.parentRefs[0].sectionName=https'

kubectl label ns traefik devhub.srkn.me/gateway=true --overwrite
```

Then patch the Gateway listener once to allow dev namespaces (see
`Prerequisites`).

## TCP backing services

To expose `postgres`, `mysql`, `redis`, `mongodb`, etc., enable TCP routing:

```yaml
routing:
  tcp:
    enabled: true
    parentRef:
      name: tcp-gateway
      namespace: traefik
    portPool:
      - { sectionName: "tcp-30000", port: 30000 }
      - { sectionName: "tcp-30001", port: 30001 }
      - { sectionName: "tcp-30002", port: 30002 }
```

The admin pre-provisions a Gateway with one TCP listener per pool entry, e.g.:

```yaml
listeners:
  - name: tcp-30000
    port: 30000
    protocol: TCP
    allowedRoutes:
      namespaces:
        from: Selector
        selector:
          matchLabels:
            devhub.srkn.me/dev-namespace: "true"
  - name: tcp-30001
    port: 30001
    # ...
```

The operator allocates a sectionName per AppInstance from the pool and
reports `status.tcpEndpoint = <baseDomain>:<port>` once admitted. Clients
connect via that endpoint (`psql -h apps.example.com -p 30000`).

## Hostname template

`routing.hostnameTemplate` is a Go template with `{ .Name, .Namespace,
.BaseDomain }`. Default produces hostnames like `redis-alice.apps.example.com`
so a single-level wildcard cert covers every dev namespace. You can override
it (e.g. `{{ .Name }}.{{ .Namespace }}.{{ .BaseDomain }}`) if you have a
multi-level cert strategy — but be aware that wildcards only cover one level
of subdomain.

## Removing the release

```bash
helm uninstall devhub -n devhub-system
```

CRDs are retained by default (Helm convention — installing them via the
`crds/` directory means they survive uninstall). To remove them:

```bash
kubectl delete crd appinstances.devhub.srkn.me apptemplates.devhub.srkn.me \
  developerenvironments.devhub.srkn.me workspaces.devhub.srkn.me
```

## Values

See [`values.yaml`](./values.yaml). Required: `routing.baseDomain`
(and `routing.http.parentRefs[]`) to enable auto-exposure. Without these,
the operator runs but creates no routes.
