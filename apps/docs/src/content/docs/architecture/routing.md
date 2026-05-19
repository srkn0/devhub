---
title: Routing & exposure
description: Why HTTP services auto-expose through Gateway API, why TCP backing services don't, and how the hostname template + wildcard cert work.
sidebar:
  order: 3
---

The operator creates HTTPRoute resources that attach via `parentRefs` to a Gateway you already have. The chart never creates the Gateway, the Certificate, or the TLS Secret.

That's a deliberate bring-your-own stance. TLS strategy and cluster networking already exist in any real environment, and we don't want to clobber them.

## The asymmetry: HTTP exposes, TCP doesn't

The presets divide cleanly.

| Preset | Auto-exposed? | Why |
|---|---|---|
| postgres, mysql, mongodb, redis | No | Pure TCP. No Host header to route on, no SNI for a non-TLS protocol. |
| nats, rabbitmq, elasticsearch, minio | Yes (management UI / HTTP API) | The exposed port is HTTP. Routable by hostname. |

This is encoded in the `Presets` map in apps/operator/internal/templates/builtin.go. Each preset has an optional `ExposeHttpPort`.

If set, `effectiveExpose()` (in apps/operator/internal/controller/appinstance_route.go) returns that port and the operator provisions an HTTPRoute. If not, no route — the service stays ClusterIP only.

For Postgres and friends there's no good external exposure story without a per-instance load balancer or a protocol-aware proxy. Dev environments live *in* the cluster. The workspace pod talks to `postgres.devhub-alice.svc.cluster.local:5432` directly, and the UI shows that connection string. For developers running an IDE off-cluster, `kubectl port-forward` covers the gap.

## Creator-defined exposure (custom / helm / manifest)

Custom AppTemplates can opt their own services into the same HTTPRoute mechanism by setting `spec.expose` at create time. The form on `/templates/new` exposes a checkbox per source type.

| Source | `spec.expose` shape | Notes |
|---|---|---|
| custom | `{ httpPort, path? }` | `backendServiceName` defaults to the AppInstance name. The operator creates exactly one Service of that name. |
| helm | `{ httpPort, path?, backendServiceName }` | The Service the chart renders is named by the chart's own conventions (release fullname, etc.). The creator names which Service to route to. |
| manifest | `{ httpPort, path?, backendServiceName }` | Same as helm — raw YAML may declare several Services. |

`backendServiceName` is required for helm and manifest sources. Zod rejects the create at the API boundary if absent; `effectiveExpose()` returns nil at reconcile time if a hand-written CR slips past the API.

The same hostname pattern applies — `<instance>-<env>.<baseDomain>` — so a custom template gets the wildcard cert and Gateway listener for free.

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

The operator reads its `parentRefs` list from a runtime config file mounted by the Helm chart (`--routing-config=/etc/devhub/routing.yaml`, populated from `operator.routing.*` values). The chart's `NOTES.txt` walks through setting the right name / namespace / sectionName for your Gateway.

The Gateway listener has to permit dev namespaces. `from: All` is easiest. For tighter control, use a label selector matching `devhub.srkn.me/dev-namespace=true` — the operator labels each dev namespace it creates.

No `ReferenceGrant` is needed. Routes reference Services in the *same* namespace as themselves. The cross-namespace hop is between the route (in `devhub-alice`) and the Gateway (in the admin's namespace), which Gateway API supports out of the box.

## The hostname template

The default is `{{ .Name }}-{{ .Namespace }}.{{ .BaseDomain }}`, parsed once at startup. For an AppInstance named `postgres` in namespace `devhub-alice` with `BaseDomain = apps.example.com`, you get `postgres-alice.apps.example.com`.

That shape is deliberate. Every tenant and every instance gets a unique subdomain under one shared parent, so a single-level wildcard cert (`*.apps.example.com`) covers every environment. No per-tenant cert provisioning, no DNS roundtrip per workspace.

The template is a Go `text/template`, so a BYO config can change the layout — e.g. `{{ .Namespace }}.dev.example.com/{{ .Name }}` to nest by tenant. Variables:

| Variable | Source |
|---|---|
| `.Name` | The AppInstance / Workspace name (`metadata.name`) |
| `.Namespace` | The tenant namespace, with the `devhub-` prefix stripped by the template logic |
| `.BaseDomain` | `operator.routing.baseDomain` from chart values |

Source: apps/operator/internal/routing/config.go.

## What devhub does NOT do

- **Provision Gateways.** That's an admin / cluster-platform concern. The chart README has examples for Traefik (k3s default) and Envoy Gateway.
- **Provision TLS.** Use whatever cert-manager, external-secrets, or pre-provisioned-Secret flow you already have. Wherever the Gateway terminates TLS, that's what users get.
- **Auto-route helm / manifest templates without an explicit backend.** Charts and raw YAML can declare any number of Services with arbitrary names — the operator can't infer which one to route to. The template creator names it via `spec.expose.backendServiceName`. If that's missing, `effectiveExpose()` returns nil and no route is provisioned. Defence in depth against hand-written YAML that bypasses the API form's required-field check.
- **Route raw TCP.** See above. Workspace ↔ backing-service traffic stays in-cluster.

The chart README documents three TLS strategies end to end: pre-provisioned wildcard, cert-manager DNS-01, and upstream TLS termination.
