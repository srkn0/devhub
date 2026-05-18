---
title: Routing & exposure
description: Why HTTP services auto-expose through Gateway API, why TCP backing services don't, and how the hostname template + wildcard cert work.
sidebar:
  order: 3
---

The operator creates `HTTPRoute` resources that attach (via `parentRefs`) to a Gateway you already have. The chart never creates the Gateway, the Certificate, or the TLS Secret — that's a deliberate **BYO** stance because TLS strategy and cluster networking already exist in any real environment and we don't want to clobber them.

## The asymmetry: HTTP exposes, TCP doesn't

The presets divide cleanly:

| Preset | Auto-exposed? | Why |
|---|---|---|
| `postgres`, `mysql`, `mongodb`, `redis` | No | Pure TCP. No `Host:` header to route on, no SNI for a non-TLS protocol. |
| `nats`, `rabbitmq`, `elasticsearch`, `minio` | Yes (mgmt UI / HTTP API) | The exposed port is HTTP. Routable by hostname. |

This is encoded in `internal/templates/builtin.go`'s `Presets` map: each preset has an optional `ExposeHttpPort`. If set, the AppTemplate's `effectiveExpose()` (in `internal/controller/appinstance_route.go`) returns that port and the operator provisions an `HTTPRoute`. If not, no route — the service stays `ClusterIP` only.

For Postgres etc. there's no good external exposure story without a per-instance LB or a protocol-aware proxy. Dev environments live **in** the cluster — the workspace pod talks to `postgres.devhub-alice.svc.cluster.local:5432` directly, and the UI shows that connection string. For developers running an IDE off-cluster, `kubectl port-forward` covers the gap.

## How HTTPRoute attaches cross-namespace

```
   admin's namespace (Traefik / contour / Envoy Gateway / …)
   ┌─────────────────────────────────────────────┐
   │  Gateway "platform-gateway"                  │
   │    listeners:                                │
   │      - name: websecure                       │
   │        port: 443                             │
   │        tls: { certRef: wildcard-tls }        │
   │        allowedRoutes:                        │
   │          namespaces: { from: All }           │
   └─────────────────────────────────────────────┘
                       ▲ parentRef
                       │
   ┌───────────────────┴─────────────────────────┐
   │  tenant namespace devhub-alice               │
   │  HTTPRoute "postgres" (owned by AppInstance) │
   │    hostnames: [postgres-alice.apps.example.com]│
   │    backendRefs: [ Service "postgres" :8222 ] │
   └──────────────────────────────────────────────┘
```

`parentRefs[]` is read from the operator's runtime config (`--routing-config=/etc/devhub/routing.yaml`, which the Helm chart writes from `operator.routing.*` values). The chart's NOTES.txt walks through how to set the right `name` / `namespace` / `sectionName` for your Gateway.

The Gateway listener must permit the dev namespaces. `from: All` is the easiest; for tighter control, use a label selector matching `devhub.srkn.me/dev-namespace=true` — the operator labels each dev namespace it creates.

No `ReferenceGrant` is needed: routes reference Services in the **same** namespace as themselves. Cross-namespace is only between the route (in `devhub-alice`) and the Gateway (in the admin's namespace), which Gateway API supports out of the box.

## The hostname template

`Config.HostnameTemplate` (default `{{ .Name }}-{{ .Namespace }}.{{ .BaseDomain }}`) is parsed once at `routing.Load()` time (see `internal/routing/config.go`). For an AppInstance named `postgres` in namespace `devhub-alice` with `BaseDomain = "apps.example.com"`, you get `postgres-alice.apps.example.com`.

That shape is deliberate — every tenant + every instance gets a unique subdomain under one shared parent, so a **single-level wildcard cert** (`*.apps.example.com`) covers every developer environment. No per-tenant cert provisioning, no DNS roundtrip per workspace.

The template is a `text/template`, so the BYO config can change the layout — e.g. `{{ .Namespace }}.dev.example.com/{{ .Name }}` to nest by tenant. The variables available:

| Variable | Source |
|---|---|
| `.Name` | The AppInstance / Workspace name (CR `metadata.name`) |
| `.Namespace` | The tenant namespace (`devhub-<envName>`, stripped of the prefix by the template logic) |
| `.BaseDomain` | `operator.routing.baseDomain` from chart values |

## What devhub does NOT do

- **Provision Gateways.** That's an admin / cluster-platform concern. The chart README has examples of how to set one up with Traefik (k3s default) and with Envoy Gateway.
- **Provision TLS.** Use whatever cert-manager / external-secrets / pre-provisioned-Secret flow you already have. Wherever the Gateway terminates TLS, that's what users get.
- **Auto-expose Helm / manifest templates.** Those bring their own routes (or none) — the operator can't infer the backend Service name from arbitrary YAML, so it stays out of the way even if `spec.expose` is set. This is enforced in `effectiveExpose()` (one place).
- **Route raw TCP.** See above — workspace ↔ backing-service traffic stays in-cluster.

The chart README covers three TLS strategies (pre-provisioned wildcard, cert-manager DNS-01, upstream TLS termination) end-to-end.
