---
title: CRDs
description: Reference for the four CRDs in devhub.srkn.me/v1alpha1 and their lifecycles.
sidebar:
  order: 2
---

Four CRDs in the `devhub.srkn.me/v1alpha1` API group. The Go types live in apps/operator/api/v1alpha1/, and the YAML schemas are generated from kubebuilder markers.

CI fails the build if the generated CRDs in the operator drift from the copy in the Helm chart. See [.github/workflows/docker-build.yaml](https://github.com/srkn0/devhub/blob/main/.github/workflows/docker-build.yaml).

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

Solid arrows are Kubernetes OwnerReferences (delete cascades). Dotted arrows are logical containment or references by name.

Delete an Environment and the namespace plus everything in it goes with it. No manual cleanup.

## Environment

- **Scope:** cluster
- **Source:** apps/operator/api/v1alpha1/environment_types.go
- **Reconciler:** internal/controller/environment_controller.go

One per tenant. The reconciler provisions three things in the tenant's namespace:

- A Namespace named `devhub-<envName>`, owned by the Environment so it cascade-deletes.
- A NetworkPolicy named `devhub-env-policy`. Egress-only: DNS, public internet, same-namespace pod traffic.
- A ResourceQuota that caps total `limits.cpu`, `limits.memory`, `requests.storage`, and pod count.
- A LimitRange that fills in per-container default + defaultRequest, so charts without explicit resources still satisfy the quota.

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
- **Source:** apps/operator/api/v1alpha1/apptemplate_types.go
- **Reconciler:** internal/controller/apptemplate_controller.go (validation only — see below)

A blueprint. Four mutually-exclusive source types, enforced by a CEL rule at admission:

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

Built-in templates are seeded on operator startup. The seeder runs under leader election with retry + backoff; the API refuses manual creation of a `builtin` source, so there's no race between the seeder and an admin user.

The controller's job is narrow: validate the source and stamp a `Ready` condition. The reasons it can stamp:

- `ValidPreset` — built-in source, preset name recognised.
- `ValidCustom` / `ValidHelm` / `ValidManifest` — user-defined source, shape is OK.
- `UnknownPreset`, `MissingImage`, `IncompleteHelmSource`, `ManifestInvalid` — failure modes.

The controller also populates `status.instanceCount` from a field index over AppInstances, so `kubectl get apptemplates` shows real usage at a glance.

## AppInstance

- **Scope:** namespaced (in a tenant's `devhub-<envName>`)
- **Source:** apps/operator/api/v1alpha1/appinstance_types.go
- **Reconciler:** internal/controller/appinstance_controller.go, with per-source dispatch in appinstance_builtin.go, appinstance_custom.go, appinstance_helm.go, appinstance_manifest.go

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

Helm-source instances are the exception to the Owns-watch model. Helm's chart resources don't carry OwnerReferences back to the AppInstance, so the watch never fires. The Helm reconciler instead requeues every 15 seconds until the release reports `deployed`. See `helmPendingRequeue` in appinstance_helm.go.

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
- **Source:** apps/operator/api/v1alpha1/workspace_types.go
- **Reconciler:** internal/controller/workspace_controller.go, plus workspace_resources.go and workspace_route.go

A vscode-server pod with attached git repos and an optional SSH key. Always auto-exposed via HTTPRoute. (AppInstance exposure is opt-in; for Workspace it's the whole point.)

```yaml
spec:
  repositories:
    - { url: "git@github.com:alice/my-repo.git" }
  sshKeySecretRef: { name: ws-alpha-ssh-key }
  resources:
    cpu: "2"
    memory: 2Gi
```

Owns Deployment, Service, PVC, and HTTPRoute. All four are prefixed `ws-<name>` so they don't collide with AppInstance resources that happen to share a name.

Status mirrors AppInstance's: `phase`, `ready`, `url`, `conditions`.

## Status conditions: the four constants

All four CRDs use `metav1.Condition`-style status, with reasons and observed-generation stamping centralised in internal/condition/. The most common condition types:

| Condition | Set on | Common reasons |
|---|---|---|
| `Ready` | every CRD | `Reconciling`, `Provisioned`, `DeploymentReady`, `HelmDeployed`, `HelmFailed`, `BuildFailed`, `CreateFailed` |
| `NamespaceReady` | Environment | `Provisioned`, `NamespaceFailed`, `NetworkPolicyFailed`, `ResourceQuotaFailed` |
| `TemplateValid` | AppInstance | `Provisioned`, `TemplateNotFound`, `NoSource` |
| `RouteReady` | AppInstance, Workspace | `RouteReady`, `NotExposed`, `RoutingDisabled`, `BuildFailed`, `ApplyFailed` |

Full list in apps/operator/api/v1alpha1/conditions.go.
