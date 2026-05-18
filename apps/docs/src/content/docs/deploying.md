---
title: Deploying
description: Helm install path — prerequisites, values that matter, the bundled-Postgres tradeoff.
---

The whole stack installs from one OCI Helm chart at `oci://ghcr.io/srkn0/charts/devhub:<version>`. The chart is an umbrella with three subcharts (`operator`, `server`, `web`); each can be toggled off with `<subchart>.enabled=false`.

For a kind / local install, the [local-cluster](/developing/local-cluster/) page has a one-script bootstrap. The notes below are for real clusters where you already have a Gateway, TLS, and DNS in some form.

## Prerequisites

Five things must exist (or be provisioned by you) before `helm install`:

1. **A Kubernetes cluster** with the Gateway API standard-channel CRDs installed (1.0.0+).
2. **A `GatewayClass`** managed by your chosen controller (Traefik, Envoy Gateway, contour, Istio, …).
3. **A `Gateway` resource** with at least one HTTP and/or HTTPS listener whose `allowedRoutes.namespaces.from: All` (or a `Selector` matching the label `devhub.srkn.me/dev-namespace=true` — the operator adds this label to every dev namespace).
4. **Wildcard DNS** for your chosen base domain — e.g. `*.apps.example.com` → the load balancer fronting the Gateway.
5. **TLS** for that wildcard. Three patterns documented in the chart README at `packages/charts/devhub/README.md`:
   - **Pre-provisioned wildcard Secret** (any source — corporate CA, manually-issued ACME, etc.).
   - **cert-manager DNS-01** with the appropriate DNS provider.
   - **Upstream TLS termination** (LB terminates TLS, Gateway sees HTTP).

The chart does **not** create the Gateway, Certificate, or TLS Secret — your TLS strategy stays exactly the way you already have it.

## The minimum-viable install

```sh
helm install devhub oci://ghcr.io/srkn0/charts/devhub \
  --version 0.5.0 \
  --namespace devhub-operator-system --create-namespace \
  --set "operator.routing.baseDomain=apps.example.com" \
  --set "operator.routing.http.parentRefs[0].name=platform-gateway" \
  --set "operator.routing.http.parentRefs[0].namespace=gateway-system" \
  --set "operator.routing.http.parentRefs[0].sectionName=websecure" \
  --set "web.ingress.enabled=true" \
  --set "web.ingress.host=devhub.example.com" \
  --set "web.ingress.className=traefik" \
  --set "server.config.betterAuthUrl=https://devhub.example.com"
```

Five things to set, four of them about routing:

- `operator.routing.baseDomain` — the wildcard parent your DNS + cert covers.
- `operator.routing.http.parentRefs[0]` — points at the Gateway the operator's `HTTPRoute` resources will attach to.
- `web.ingress.enabled` — exposes the Next.js UI through your Ingress controller (or use Gateway API instead — see below).
- `server.config.betterAuthUrl` — Better-Auth uses this for OAuth callback URLs and password-reset links. **Must** be the user-facing URL of the web app. If you leave it at the localhost default and have `ingress.enabled=true`, the chart NOTES warn loudly.

## Values that matter

### Database

| Path | Default | Notes |
|---|---|---|
| `global.postgres.bundled.enabled` | `true` | Provisions a single-replica Postgres + 8Gi RWO PVC. **Demo only** — single point of failure, downtime on every upgrade. |
| `global.postgres.bundled.persistence.size` | `8Gi` | Bump for non-toy installs that stick with bundled. |
| `server.config.databaseUrl` | `""` | When set, the chart skips the bundled Postgres path and reads from this URL. Use this for managed Postgres (RDS, Cloud SQL, CloudNativePG). |
| `server.config.existingSecret.enabled` | `false` | When `true`, every server env var is wired via `secretKeyRef` into a pre-existing Secret. Useful with sealed-secrets / ESO / Vault. |

### Routing

| Path | Default | Notes |
|---|---|---|
| `operator.routing.baseDomain` | `""` | **Required** to enable auto-exposure. Empty means routes aren't created. |
| `operator.routing.hostnameTemplate` | `{{ .Name }}-{{ .Namespace }}.{{ .BaseDomain }}` | The Go template that produces `<instance>-<env>.<baseDomain>`. |
| `operator.routing.http.parentRefs[]` | `[]` | List of Gateways to attach to. At least one is required when `baseDomain` is set. |

### Security

| Path | Default | Notes |
|---|---|---|
| `networkPolicy.enabled` | `true` | NetworkPolicies confining web ↔ server ↔ postgres. Silently ignored by clusters without an NP controller. |
| `networkPolicy.ingressControllerNamespace` | `""` | When set, web ingress is restricted to that ingress controller's namespace. Empty allows any in-cluster source (port-forward still works). |
| `server.securityContext.readOnlyRootFilesystem` | `true` | Server runs with a RO root FS. Pod Security Standards `restricted`-compatible. |
| `web.securityContext.readOnlyRootFilesystem` | (unset) | Next.js standalone writes `.next/cache`, so the root FS stays writable. Everything else (`runAsNonRoot`, capabilities drop, seccomp) is on by default. |

### Email

| Path | Default | Notes |
|---|---|---|
| `server.smtp.host` | `""` | Leave empty and the mailer logs every outbound message (including password-reset URLs with the token) to stdout. Intentional for demos; configure real SMTP for production. |
| `server.smtp.from` | `""` | Required when `host` is set — env validation refuses to start otherwise. |

## What to do after install

1. Wait for pods to come up: `kubectl -n devhub-operator-system get pods -w`.
2. Open the URL: `https://devhub.example.com` (or whatever you set for `web.ingress.host`).
3. Sign up — **the first user becomes the platform admin**. Sign up before exposing the UI to anyone you don't want as admin.
4. Create a `DeveloperEnvironment`: either via the `/environments` page in the UI, or with the YAML in the NOTES output.
5. Switch to that environment in the sidebar, deploy your first AppInstance from `/instances/new`.

## Operator-only install

If you have your own API + web and just want the operator + CRDs:

```sh
helm install devhub oci://ghcr.io/srkn0/charts/devhub \
  --version 0.5.0 \
  --namespace devhub-operator-system --create-namespace \
  --set server.enabled=false \
  --set web.enabled=false \
  --set global.postgres.bundled.enabled=false \
  --set "operator.routing.baseDomain=apps.example.com" \
  --set "operator.routing.http.parentRefs[0].name=..." \
  --set "operator.routing.http.parentRefs[0].namespace=..."
```

The operator + CRDs install; everything else is your problem.
