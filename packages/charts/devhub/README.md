# devhub Helm Chart

Installs the devhub operator: CRDs, RBAC, and the controller manager. The
operator auto-provisions developer namespaces, deploys backing services from a
template catalog, and runs code-server workspaces — exposing the HTTP-facing
ones (workspaces and HTTP AppInstances) via Gateway API `HTTPRoute`s that
attach to a `Gateway` you provide.

## Architecture

- **Workspaces** are always exposed externally via `HTTPRoute` so developers
  can open code-server in their browser.
- **HTTP AppInstances** (minio console, rabbitmq mgmt UI, elasticsearch,
  nats monitoring, etc.) are exposed via `HTTPRoute` when the AppTemplate
  declares `spec.expose.httpPort` (builtin presets ship with sensible
  defaults).
- **TCP backing services** (postgres, mysql, redis, mongodb) are
  intentionally **ClusterIP-only**. Developers reach them from inside their
  workspace via in-cluster Service DNS:
  ```
  psql -h postgres -p 5432
  redis-cli -h redis
  mongosh mongodb://mongo:27017
  ```
  This avoids per-protocol proxies, hostname certificates, and external TCP
  exposure entirely. If a developer wants to preview a service from their
  laptop browser, `code-server`'s built-in "Forward Port" feature uses the
  `PROXY_DOMAIN` we set on each workspace so previews land under your
  wildcard cert automatically.

## What this chart does **not** do

The chart is deliberately **BYO** ("bring your own") for cluster networking:

- **Gateway**: you must already have a `Gateway` resource. The operator only
  creates `HTTPRoute` resources that attach to it via `parentRefs`.
- **TLS certificate**: the chart does not create `Certificate`, `ClusterIssuer`,
  or TLS `Secret` resources. Use whatever source you prefer — cert-manager
  DNS-01 for wildcards, pre-provisioned wildcard secrets from your corporate
  CA, ACME-via-LB, external-secrets, etc. Whatever your Gateway listener
  terminates is what users get.

This keeps the chart minimal and works with any TLS strategy your team already
has — no required cert-manager dependency, no DNS provider lock-in.

### Operator RBAC scope

The operator's `ClusterRole` grants cluster-wide `get/list/watch/create/
update/patch/delete` on `Secrets`. This is wider than ideal — the operator
only needs to write SSH-key secrets and workspace credential secrets inside
dev-environment namespaces — but Kubernetes RBAC has no built-in way to
say "all `Secrets` in namespaces matching label `devhub.srkn.me/managed=true`".

If the blast radius matters for your cluster, the recommended hardening is
a `ValidatingAdmissionPolicy` (K8s 1.30+) that rejects operator Secret
writes to namespaces it didn't provision. Out of scope for this chart —
file an issue if you want a sample policy.

For low-trust clusters, also enable the optional `NetworkPolicy` set
(`networkPolicy.enabled=true`, default on) so a compromised platform pod
can't pivot to scan the cluster on the side.

## Prerequisites

1. Kubernetes ≥ 1.29 with the Gateway API `v1` CRDs installed.
2. A `Gateway` resource provisioned by an admin, with a TLS-terminating
   listener (typically port 443). The listener's `allowedRoutes.namespaces.from`
   should permit dev namespaces — easiest is `from: All`; for tighter control
   use a Selector matching the `devhub.srkn.me/dev-namespace: "true"` label
   that the operator applies to each dev namespace.

The dev-namespace NetworkPolicy the operator creates is **egress-only**
(restricts what dev pods can reach: DNS + outbound HTTPS + same-namespace
pod-to-pod). Ingress is unrestricted, so no label or NetworkPolicy tweak is
needed on the Gateway's namespace for Traefik/Envoy/etc. to reach workspace
and app pods.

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
        from: All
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

The chart ships with sane defaults — a bundled Postgres (Deployment + PVC),
auto-generated `BETTER_AUTH_SECRET`, and an init container that runs Prisma
migrations on every server rollout. A minimal install:

```bash
helm upgrade --install devhub packages/charts/devhub \
  --namespace devhub-operator-system --create-namespace
kubectl -n devhub-operator-system port-forward svc/devhub-web 3000:3000
# open http://localhost:3000
```

For a real deploy, point at a Gateway:

```bash
helm upgrade --install devhub packages/charts/devhub \
  --namespace devhub-operator-system --create-namespace \
  --set operator.routing.baseDomain=apps.example.com \
  --set 'operator.routing.http.parentRefs[0].name=traefik-gateway' \
  --set 'operator.routing.http.parentRefs[0].namespace=traefik' \
  --set 'operator.routing.http.parentRefs[0].sectionName=https' \
  --set server.config.betterAuthUrl=https://devhub.apps.example.com
```

### Database

The chart bundles a single-replica Postgres 16 by default — fine for demos
and dev clusters, not for production. To use an external DB (CloudNativePG,
RDS, Aurora, etc.):

```bash
helm upgrade --install devhub packages/charts/devhub \
  --namespace devhub-operator-system --create-namespace \
  --set global.postgres.bundled.enabled=false \
  --set server.config.databaseUrl='postgresql://user:pass@host:5432/db'
```

Or reference an existing Secret via `server.config.existingSecret.enabled=true`
plus `secretName`/`*Key` overrides.

### Migrations

Prisma's `migrate deploy` runs as an init container on the server Deployment.
Idempotent + uses an advisory lock, so concurrent runners (rolling updates,
HPA scale-up) won't conflict. Disable with `server.migrations.enabled=false`
when you orchestrate migrations elsewhere.

## Hostname template

`operator.routing.hostnameTemplate` is a Go template with `{ .Name, .Namespace,
.BaseDomain }`. Default produces hostnames like `redis-alice.apps.example.com`
so a single-level wildcard cert covers every dev namespace. You can override
it (e.g. `{{ .Name }}.{{ .Namespace }}.{{ .BaseDomain }}`) if you have a
multi-level cert strategy — but be aware that wildcards only cover one level
of subdomain.

## Removing the release

```bash
helm uninstall devhub -n devhub-operator-system
```

CRDs are retained by default (Helm convention — installing them via the
`crds/` directory means they survive uninstall). To remove them:

```bash
kubectl delete crd appinstances.devhub.srkn.me apptemplates.devhub.srkn.me \
  developerenvironments.devhub.srkn.me workspaces.devhub.srkn.me
```

## Metrics

The operator exposes Prometheus metrics at `/metrics`. Two postures, switched
via `operator.metrics.secure`:

| Mode           | Endpoint                                 | Auth                                        | Default |
|----------------|------------------------------------------|---------------------------------------------|---------|
| `secure: true` | HTTPS on `:8443` with self-signed cert   | controller-runtime TokenReview + SAR        | ✅      |
| `secure: false`| Plain HTTP on the configured port        | none — gate via NetworkPolicy if needed     |         |

A `ClusterIP` `Service` named `<release>-operator-metrics` is always rendered
when `operator.metrics.enabled` is true. A `ServiceMonitor` for
prometheus-operator-based stacks is gated separately:

```yaml
operator:
  metrics:
    serviceMonitor:
      enabled: true
      labels:
        release: kube-prometheus-stack   # match your Prometheus's selector
```

When `secure: true`, scrapers must authenticate. The chart ships an opt-in
minimal `ClusterRole` you can bind to Prometheus's `ServiceAccount`:

```yaml
operator:
  metrics:
    reader:
      create: true   # renders <release>-operator-metrics-reader
```

then in your monitoring stack's values:

```yaml
prometheus:
  prometheusSpec:
    additionalArgs: []
  serviceAccount:
    name: prometheus-k8s
# Bind the operator's metrics-reader role to that SA in your own RBAC.
```

For TLS verification, the default `ServiceMonitor` has
`tlsConfig.insecureSkipVerify: true` (matches the controller-runtime
self-signed cert). Use cert-manager + the `metrics-cert-*` flags on the
manager binary for production.

## Values

See [`values.yaml`](./values.yaml). Required to enable HTTP auto-exposure:
`operator.routing.baseDomain` and `operator.routing.http.parentRefs[]`.
Without these, the operator runs but creates no routes.
