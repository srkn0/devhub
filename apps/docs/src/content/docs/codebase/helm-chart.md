---
title: Helm chart (packages/charts/devhub)
description: Umbrella + three subcharts, CRD sync verification, what's templated where.
sidebar:
  order: 5
---

packages/charts/devhub/ ships as an OCI Helm chart at `oci://ghcr.io/srkn0/charts/devhub:<version>`, published by .github/workflows/docker-build.yaml on tag push.

It's an umbrella with three subcharts under charts/ and a small set of umbrella-level templates that wire the shared infra (bundled Postgres, NetworkPolicies).

```
packages/charts/devhub/
├── Chart.yaml                       umbrella; declares dependencies on each subchart
├── values.yaml                      umbrella defaults; merged into subchart values
├── README.md                        prerequisites, TLS strategies, install patterns
├── crds/                            CRD YAML, kept in sync with apps/operator/config/crd/bases
│   └── devhub.srkn.me_*.yaml
├── templates/                       umbrella-only resources
│   ├── postgres-deployment.yaml     bundled Postgres (gated on global.postgres.bundled.enabled)
│   ├── postgres-service.yaml
│   ├── postgres-pvc.yaml
│   ├── postgres-secret.yaml         lookup-and-preserve password across upgrades
│   ├── networkpolicy.yaml           web → server → postgres default-deny + allow
│   └── NOTES.txt                    post-install verification + smoke-test commands
└── charts/
    ├── operator/                    Go controller manager
    ├── server/                      Hono + tRPC API
    └── web/                         Next.js UI
```

## Three subcharts, one toggle each

Every subchart has `enabled: true / false` at the top of its values. Disable any of them to run only part of the stack — e.g. point at an external operator while iterating on the web.

| Subchart | Renders | Notable values |
|---|---|---|
| operator | Deployment + ServiceAccount + ClusterRole + ClusterRoleBinding + optional ServiceMonitor | `routing.baseDomain`, `routing.http.parentRefs[]`, `metrics.secure` |
| server | Deployment (with `prisma migrate deploy` initContainer) + Service + Secret + RBAC | `config.databaseUrl` (empty → bundled), `config.betterAuthUrl`, `smtp.*`, `config.existingSecret.enabled` |
| web | Deployment + Service + optional Ingress + Secret | `config.serverUrl` (empty → derived), `ingress.{enabled,host,className,tls}` |

The chart is strictly bring-your-own for cluster networking. It does *not* create a Gateway, a Certificate, a TLS Secret, or a cert-manager Issuer. The README walks through three TLS patterns — pre-provisioned wildcard, cert-manager DNS-01, upstream termination.

## Shared config: the existingSecret pattern

Each subchart can read its env from either inline values or a pre-created Secret:

```yaml
server:
  config:
    databaseUrl: "postgresql://..."     # inline path
    existingSecret:
      enabled: true                      # OR: bring your own
      secretName: my-platform-secrets
      databaseUrlKey: DATABASE_URL
      betterAuthSecretKey: BETTER_AUTH_SECRET
      betterAuthUrlKey: BETTER_AUTH_URL
```

With `existingSecret.enabled=true`, the deployment wires each env var via `valueFrom.secretKeyRef` into the named Secret, using the per-key names you provide. The chart never creates its own Secret in this mode. Useful for sealed-secrets, ESO, or just standardising on one secrets-management tool.

On the inline path, the chart generates `<release>-server-config` from values. A Helm `lookup` *preserves* an auto-generated `BETTER_AUTH_SECRET` across upgrades. Many charts get this wrong and rotate the secret on every `helm upgrade`, invalidating all sessions.

## Bundled Postgres

The default is `global.postgres.bundled.enabled: true`. The chart provisions a single-replica Postgres Deployment, an RWO PVC, an auto-generated password Secret, and a ClusterIP Service.

`strategy: Recreate` prevents two Postgres pods from racing for the same PVC during a rolling update.

The NOTES.txt warns explicitly that this is a demo path. Single replica. No automated backups. Downtime on every upgrade. For production: external Postgres (RDS, Cloud SQL) or CloudNativePG in the cluster.

## CRD sync verification

The CRD YAML in crds/ must match apps/operator/config/crd/bases/ byte-for-byte. CI runs `diff -r` between them and fails the build on drift:

```yaml
- name: Verify CRD sync
  run: |
    diff -r apps/operator/config/crd/bases packages/charts/devhub/crds || {
      echo "::error::CRDs out of sync. Run 'make manifests' in apps/operator and copy."
      exit 1
    }
```

The local workflow:

1. Edit `*_types.go`.
2. `make manifests`.
3. `cp apps/operator/config/crd/bases/* packages/charts/devhub/crds/`.

CI catches the case where someone forgot the copy.

## NetworkPolicies

The chart currently renders a NetworkPolicy only for the operator metrics
endpoint, gated by `operator.metrics.networkPolicy.enabled`. Tenant
NetworkPolicies are created by the Environment controller when an Environment
CR is reconciled. The umbrella chart does not yet render web/server/postgres
pod-to-pod NetworkPolicies; the graph below is the target call graph to harden
against:

```mermaid
flowchart TD
    user(["In-cluster source<br/>or ingress namespace"])
    kubelet["kubelet<br/>liveness + readiness"]
    apisrv[("Kubernetes apiserver<br/>443 / 6443")]
    smtp(("OAuth + SMTP<br/>443 / 587 / 465"))
    dns[("DNS")]

    web["web pod"]
    server["server pod"]
    postgres["postgres pod"]

    user -->|HTTP| web
    web -->|"/trpc, /api"| server
    kubelet -.->|probes| web
    kubelet -.->|probes| server
    kubelet -.->|probes| postgres
    server -->|DATABASE_URL| postgres
    server --> apisrv
    server --> smtp
    server --> dns
    postgres --> dns

    classDef ext fill:#fff,stroke:#888,color:#000
    classDef pod fill:#eef,stroke:#446,color:#000
    classDef sys fill:#ffd,stroke:#a82,color:#000
    class user,smtp,dns,apisrv,kubelet ext
    class web,server,postgres pod
```

Clusters without a NetworkPolicy controller (kindnet, flannel without `--network-policy`) silently ignore NetworkPolicy resources, so the operator metrics toggle is safe to leave on by default.

## CI version sync

On tag push (`refs/tags/v*`), the workflow patches *both* `appVersion` and `version` on every subchart's Chart.yaml, plus the umbrella's `dependencies[].version` block.

The earlier shape only patched `appVersion` on subcharts, and the umbrella resolved against stale subchart versions from the Helm dep cache. The fix lives in .github/scripts/patch-umbrella-subchart-versions.py — a small Python script the workflow shells out to.
