---
title: CRDs
description: Reference for the four CRDs in devhub.srkn.me/v1alpha1 and their lifecycles.
sidebar:
  order: 2
---

Four CRDs in API group `devhub.srkn.me/v1alpha1`. Types live in `apps/operator/api/v1alpha1/`; CRD YAML is generated from `+kubebuilder` markers via `make manifests` and synced into the Helm chart's `crds/` directory (CI fails the build on drift — see `.github/workflows/docker-build.yaml`).

## Ownership at a glance

```mermaid
flowchart LR
    Env["Environment<br/>(cluster-scoped)"]
    NS["Namespace<br/>devhub-&lt;envName&gt;"]
    NP["NetworkPolicy"]
    RQ["ResourceQuota"]
    LR["LimitRange"]

    AT["AppTemplate<br/>(cluster-scoped)"]

    AI["AppInstance<br/>(namespaced)"]
    AID["Deployment"]
    AIS["Service"]
    AIP["PVC"]
    AISC["Secret"]
    AIR["HTTPRoute<br/>(if spec.expose)"]

    WS["Workspace<br/>(namespaced)"]
    WSD["Deployment"]
    WSS["Service"]
    WSP["PVC"]
    WSR["HTTPRoute"]

    Env -->|"owns (cascade)"| NS
    NS -.->|contains| NP
    NS -.->|contains| RQ
    NS -.->|contains| LR
    NS -.->|contains| AI
    NS -.->|contains| WS

    AT -.->|spec.templateRef| AI

    AI -->|"owns"| AID
    AI -->|"owns"| AIS
    AI -->|"owns"| AIP
    AI -->|"owns"| AISC
    AI -->|"owns"| AIR

    WS -->|"owns"| WSD
    WS -->|"owns"| WSS
    WS -->|"owns"| WSP
    WS -->|"owns"| WSR

    classDef cluster fill:#fef,stroke:#849,color:#000
    classDef ns fill:#eef,stroke:#446,color:#000
    classDef leaf fill:#efe,stroke:#464,color:#000
    class Env,AT cluster
    class NS,AI,WS ns
    class NP,RQ,LR,AID,AIS,AIP,AISC,AIR,WSD,WSS,WSP,WSR leaf
```

Solid arrows are K8s `OwnerReferences` (delete cascades). Dotted arrows are
logical containment or references-by-name. Deleting an `Environment`
removes the namespace and everything in it transitively — no manual
cleanup needed.

## Environment

- **Scope:** cluster
- **Source:** `apps/operator/api/v1alpha1/environment_types.go`
- **Reconciler:** `internal/controller/environment_controller.go`

One per tenant. The reconciler provisions:

- a `Namespace` named `devhub-<envName>` (owned, cascade-GC'd on delete)
- a `NetworkPolicy` named `devhub-env-policy` in that namespace (egress-only model: DNS + HTTPS out + same-namespace pod-to-pod)
- a `ResourceQuota` capping `limits.cpu` / `limits.memory` / `requests.storage` / `pods`

Spec is intentionally small:

```yaml
spec:
  ownerEmail: alice@example.com
```

Status:

```yaml
status:
  phase: Ready | Provisioning | Failed
  namespaceName: devhub-alice
  observedGeneration: 1
  conditions:
    - type: NamespaceReady
      status: "True"
      reason: Provisioned
```

## AppTemplate

- **Scope:** cluster
- **Source:** `apps/operator/api/v1alpha1/apptemplate_types.go`
- **Reconciler:** `internal/controller/apptemplate_controller.go` (validation only — see below)

A blueprint. Four mutually-exclusive source types (CEL-enforced at admission):

```yaml
spec:
  displayName: "PostgreSQL"
  description: "Stable Postgres with persistent storage…"
  needsPassword: true
  expose:                          # optional auto-exposure via HTTPRoute
    httpPort: 8222
    path: /                        # optional, defaults to "/"
    backendServiceName: my-app     # REQUIRED for helm + manifest;
                                   # optional for builtin + custom (defaults
                                   # to the AppInstance name)
  source:
    builtin:  { preset: postgres }   # OR
    custom:   { image, ports, env, storage, resources }   # OR
    helm:     { repo, chart, version, values }   # OR
    manifest: { inline: "<raw YAML>" }
```

Built-in templates are seeded on operator startup (`cmd/seed.go` runs `internal/seed/builtin_templates.go` under leader election with retry+backoff). The API rejects manual creation of `source: builtin` — see `packages/api/src/routers/app-templates.ts`.

The controller's only job is to validate the source and stamp a `Ready` condition (`reason: ValidPreset` / `ValidCustom` / `ValidHelm` / `ValidManifest` / `UnknownPreset` / `MissingImage` / `IncompleteHelmSource` / `ManifestInvalid`). It also populates `status.instanceCount` by listing `AppInstance` resources referencing it via a registered field index — `kubectl get apptemplates` then surfaces a real usage signal.

## AppInstance

- **Scope:** namespaced (in a tenant's `devhub-<envName>`)
- **Source:** `apps/operator/api/v1alpha1/appinstance_types.go`
- **Reconciler:** `internal/controller/appinstance_controller.go` + per-source-type files: `appinstance_builtin.go`, `appinstance_custom.go`, `appinstance_helm.go`, `appinstance_manifest.go`

A materialised AppTemplate. Spec is small:

```yaml
spec:
  templateRef: postgres
  storage: 2Gi               # optional override
  envOverrides:              # optional, merged onto container env
    - { name: POSTGRES_DB, value: myapp }
```

Lifecycle:

```mermaid
stateDiagram-v2
    [*] --> Pending : create CR
    Pending --> Provisioning : finalizer added,<br/>dispatch by source type
    Provisioning --> Ready : Owns(&Deployment) watch<br/>+ readyFn() == true
    Provisioning --> Failed : build error /<br/>helm install failure
    Ready --> Provisioning : spec edited<br/>(GenerationChangedPredicate)
    Ready --> Failed : transient reconcile error
    Failed --> Provisioning : retry (manager backoff)
    Ready --> [*] : delete (finalizer runs)
    Failed --> [*] : delete (finalizer runs)
```

Helm-source instances additionally requeue every 15s while `status != deployed` because the chart's resources aren't covered by an `Owns()` watch — see `appinstance_helm.go`'s `helmPendingRequeue`.

Status:

```yaml
status:
  phase: Provisioning | Ready | Terminating | Failed
  ready: false
  credentialsSecret: postgres-credentials
  url: "https://postgres-alice.apps.example.com"   # if exposed
  observedGeneration: 2
  conditions:
    - type: Ready
      status: "True"
      reason: DeploymentReady
    - type: TemplateValid
      status: "True"
      reason: Provisioned
    - type: RouteReady
      status: "True"
      reason: RouteReady
```

## Workspace

- **Scope:** namespaced
- **Source:** `apps/operator/api/v1alpha1/workspace_types.go`
- **Reconciler:** `internal/controller/workspace_controller.go` + `workspace_resources.go`, `workspace_route.go`

A vscode-server pod with attached git repos and an optional SSH key. Always auto-exposed via HTTPRoute (unlike AppInstance, where exposure is opt-in via `spec.expose`).

```yaml
spec:
  repositories:
    - { url: "git@github.com:alice/my-repo.git" }
  sshKeySecretRef: { name: ws-alpha-ssh-key }
  resources:
    cpu: "2"
    memory: 2Gi
```

Owns Deployment + Service + PVC + HTTPRoute (all prefixed `ws-<name>` in the namespace to avoid collisions with AppInstance resources of the same name). Status mirrors AppInstance's: `phase`, `ready`, `url`, `conditions`.

## Status conditions: the four constants

All four CRDs use `metav1.Condition`-style status, with reasons and observed-generation stamping centralised in `internal/condition/`. The most common condition types:

| Condition | Set on | Common reasons |
|---|---|---|
| `Ready` | every CRD | `Reconciling`, `Provisioned`, `DeploymentReady`, `HelmDeployed`, `HelmFailed`, `BuildFailed`, `CreateFailed` |
| `NamespaceReady` | Environment | `Provisioned`, `NamespaceFailed`, `NetworkPolicyFailed`, `ResourceQuotaFailed` |
| `TemplateValid` | AppInstance | `Provisioned`, `TemplateNotFound`, `NoSource` |
| `RouteReady` | AppInstance, Workspace | `RouteReady`, `NotExposed`, `RoutingDisabled`, `BuildFailed`, `ApplyFailed` |

See `apps/operator/api/v1alpha1/conditions.go` for the full list.
