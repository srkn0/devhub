# Slice 2 — App Templates + App Instances Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement AppTemplate + AppInstance CRDs (builtin presets), API routers, web pages (/templates, /dashboard, /instances/new), and `devhub app` CLI commands.

**Architecture:** AppTemplate is a cluster-scoped CR that defines a deployable service blueprint (builtin preset for Slice 2). AppInstance is a namespaced CR in the dev namespace that the AppInstance reconciler expands into Deployment + Service + PVC + Secret. The API scopes AppInstance operations to the caller's active Better-Auth organization. The web and CLI consume the tRPC routers.

**Tech Stack:** Kubebuilder / controller-runtime (Go), @kubernetes/client-node (TypeScript), tRPC + Zod, Next.js 15 / React Query, Cobra CLI (Go), shadcn/ui

---

## Dev Environment Notes

- **Context7 MCP** for Documentation looksups for betterauth etc.
- **DevSpace** syncs local changes to the cluster live — no manual redeploys after code edits.
- **Web UI** is live at `https://aporoute.de` — use Playwright MCP for browser testing.
- **K8s MCP** available for cluster inspection.
- **Run operator changes**: DevSpace reloads the operator pod automatically on Go file changes.
- **Run migrations inside the server pod** (`server-devspace-*` in `devhub` namespace):
  ```bash
  # exec: ["sh", "-c", "cd /app/packages/db && pnpm db:migrate --name <name>"]
  ```
- **Operator generate + manifests** (run in `apps/operator/`):
  ```bash
  make generate   # regenerates zz_generated.deepcopy.go
  make manifests  # regenerates CRD YAML in config/crd/bases/
  ```
- **Active org context**: The appInstances router derives the dev namespace from `ctx.session.session.activeOrganizationId` → `prisma.environment.findUnique({ where: { orgId } })` → `"devhub-" + envName`.

---

## File Structure

**New files:**
- `apps/operator/api/v1alpha1/apptemplate_types.go` — AppTemplate CRD Go types
- `apps/operator/api/v1alpha1/appinstance_types.go` — AppInstance CRD Go types
- `apps/operator/internal/templates/builtin.go` — 8 preset builders returning `[]client.Object`
- `apps/operator/internal/controller/apptemplate_controller.go` — validates preset, sets Available condition
- `apps/operator/internal/controller/appinstance_controller.go` — creates Deployment/Service/PVC/Secret per preset
- `packages/api/src/routers/app-templates.ts` — list (any user), create/delete (adminProcedure)
- `packages/api/src/routers/app-instances.ts` — list/create/delete/getCredentials (protectedProcedure, scoped to active org)
- `apps/web/src/app/templates/page.tsx` — server component (admin auth check)
- `apps/web/src/app/templates/templates-client.tsx` — list + create AppTemplates
- `apps/web/src/app/instances/new/page.tsx` — server component
- `apps/web/src/app/instances/new/new-instance-client.tsx` — template picker + name form
- `apps/cli/cmd/app.go` — `devhub app` commands
- `apps/cli/internal/forward/forward.go` — WebSocket port-forward proxy client

**Modified files:**
- `apps/operator/api/v1alpha1/zz_generated.deepcopy.go` — regenerated
- `apps/operator/config/crd/bases/` — regenerated CRD YAMLs
- `apps/operator/cmd/main.go` — register AppTemplateReconciler + AppInstanceReconciler
- `packages/api/src/k8s-constants.ts` — add APPTEMPLATE_* and APPINSTANCE_* constants
- `packages/api/src/routers/index.ts` — add appTemplate + appInstance routers
- `apps/web/src/app/dashboard/dashboard.tsx` — replace placeholder with AppInstances list
- `apps/cli/cmd/root.go` — register appCmd

---

## Task 1: AppTemplate CRD Types

**Files:**
- Create: `apps/operator/api/v1alpha1/apptemplate_types.go`

- [ ] **Step 1: Create the types file**

```go
// apps/operator/api/v1alpha1/apptemplate_types.go
package v1alpha1

import metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

type AppTemplateSpec struct {
	DisplayName   string            `json:"displayName"`
	Description   string            `json:"description,omitempty"`
	NeedsPassword bool              `json:"needsPassword,omitempty"`
	Source        AppTemplateSource `json:"source"`
}

type AppTemplateSource struct {
	Builtin *BuiltinSource `json:"builtin,omitempty"`
}

type BuiltinSource struct {
	// +kubebuilder:validation:Enum=postgres;redis;mongodb;mysql;nats;rabbitmq;elasticsearch;minio
	Preset string `json:"preset"`
}

type AppTemplateStatus struct {
	// +patchMergeKey=type
	// +patchStrategy=merge
	// +listType=map
	// +listMapKey=type
	Conditions []metav1.Condition `json:"conditions,omitempty" patchStrategy:"merge" patchMergeKey:"type"`
}

// +kubebuilder:object:root=true
// +kubebuilder:subresource:status
// +kubebuilder:resource:scope=Cluster,shortName=apptmpl
// +kubebuilder:printcolumn:name="Display",type=string,JSONPath=`.spec.displayName`
// +kubebuilder:printcolumn:name="Preset",type=string,JSONPath=`.spec.source.builtin.preset`
// +kubebuilder:printcolumn:name="Age",type=date,JSONPath=`.metadata.creationTimestamp`

type AppTemplate struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`
	Spec              AppTemplateSpec   `json:"spec,omitempty"`
	Status            AppTemplateStatus `json:"status,omitempty"`
}

// +kubebuilder:object:root=true

type AppTemplateList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`
	Items           []AppTemplate `json:"items"`
}

func init() {
	SchemeBuilder.Register(&AppTemplate{}, &AppTemplateList{})
}
```

- [ ] **Step 2: Verify it compiles**

```bash
cd apps/operator && go build ./api/...
```

Expected: no output (success).

---

## Task 2: AppInstance CRD Types

**Files:**
- Create: `apps/operator/api/v1alpha1/appinstance_types.go`

- [ ] **Step 1: Create the types file**

```go
// apps/operator/api/v1alpha1/appinstance_types.go
package v1alpha1

import metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

type AppInstanceSpec struct {
	// +kubebuilder:validation:Required
	TemplateRef string `json:"templateRef"`
	// Optional storage override (e.g. "2Gi"). Only applies to presets that use storage.
	Storage string `json:"storage,omitempty"`
}

type AppInstanceStatus struct {
	// +patchMergeKey=type
	// +patchStrategy=merge
	// +listType=map
	// +listMapKey=type
	Conditions        []metav1.Condition `json:"conditions,omitempty" patchStrategy:"merge" patchMergeKey:"type"`
	Ready             bool               `json:"ready,omitempty"`
	CredentialsSecret string             `json:"credentialsSecret,omitempty"`
	// +kubebuilder:validation:Enum=Provisioning;Ready;Terminating;Failed
	Phase string `json:"phase,omitempty"`
}

// +kubebuilder:object:root=true
// +kubebuilder:subresource:status
// +kubebuilder:resource:scope=Namespaced,shortName=appinst
// +kubebuilder:printcolumn:name="Template",type=string,JSONPath=`.spec.templateRef`
// +kubebuilder:printcolumn:name="Phase",type=string,JSONPath=`.status.phase`
// +kubebuilder:printcolumn:name="Ready",type=boolean,JSONPath=`.status.ready`
// +kubebuilder:printcolumn:name="Age",type=date,JSONPath=`.metadata.creationTimestamp`

type AppInstance struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`
	Spec              AppInstanceSpec   `json:"spec,omitempty"`
	Status            AppInstanceStatus `json:"status,omitempty"`
}

// +kubebuilder:object:root=true

type AppInstanceList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`
	Items           []AppInstance `json:"items"`
}

func init() {
	SchemeBuilder.Register(&AppInstance{}, &AppInstanceList{})
}
```

- [ ] **Step 2: Verify it compiles**

```bash
cd apps/operator && go build ./api/...
```

Expected: no output (success).

---

## Task 3: Generate DeepCopy + CRD Manifests

**Files:**
- Modify: `apps/operator/api/v1alpha1/zz_generated.deepcopy.go`
- Modify: `apps/operator/config/crd/bases/devhub.srkn.me_apptemplates.yaml` (created)
- Modify: `apps/operator/config/crd/bases/devhub.srkn.me_appinstances.yaml` (created)

- [ ] **Step 1: Run code generation**

```bash
cd apps/operator && make generate
```

Expected: `zz_generated.deepcopy.go` now contains `DeepCopyInto`/`DeepCopyObject` for `AppTemplate`, `AppTemplateList`, `AppInstance`, `AppInstanceList`.

- [ ] **Step 2: Run manifest generation**

```bash
cd apps/operator && make manifests
```

Expected: two new files in `config/crd/bases/`:
- `devhub.srkn.me_apptemplates.yaml`
- `devhub.srkn.me_appinstances.yaml`

- [ ] **Step 3: Apply CRDs to the cluster**

```bash
cd apps/operator && kubectl apply -f config/crd/bases/devhub.srkn.me_apptemplates.yaml
kubectl apply -f config/crd/bases/devhub.srkn.me_appinstances.yaml
```

Expected: `customresourcedefinition.apiextensions.k8s.io/apptemplates.devhub.srkn.me created` (or `configured`).

- [ ] **Step 4: Commit**

```bash
git add apps/operator/api/v1alpha1/ apps/operator/config/crd/bases/
git commit -m "feat(operator): add AppTemplate and AppInstance CRD types"
```

---

## Task 4: Builtin Templates Package

**Files:**
- Create: `apps/operator/internal/templates/builtin.go`

This package translates a builtin preset + options into concrete K8s objects. The reconciler calls `BuildResources` and creates each returned object.

- [ ] **Step 1: Create the builtin.go file**

```go
// apps/operator/internal/templates/builtin.go
package templates

import (
	"fmt"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/intstr"
	"sigs.k8s.io/controller-runtime/pkg/client"
)

type BuildOpts struct {
	Password string
	Storage  string // override, e.g. "2Gi"; empty means use preset default
}

type PresetMeta struct {
	NeedsPassword  bool
	DefaultStorage string // empty = no PVC
	MainPort       int32
}

var Presets = map[string]PresetMeta{
	"postgres":      {NeedsPassword: true, DefaultStorage: "1Gi", MainPort: 5432},
	"mysql":         {NeedsPassword: true, DefaultStorage: "1Gi", MainPort: 3306},
	"mongodb":       {NeedsPassword: true, DefaultStorage: "1Gi", MainPort: 27017},
	"redis":         {NeedsPassword: false, DefaultStorage: "", MainPort: 6379},
	"nats":          {NeedsPassword: false, DefaultStorage: "", MainPort: 4222},
	"rabbitmq":      {NeedsPassword: true, DefaultStorage: "", MainPort: 5672},
	"elasticsearch": {NeedsPassword: false, DefaultStorage: "1Gi", MainPort: 9200},
	"minio":         {NeedsPassword: true, DefaultStorage: "1Gi", MainPort: 9000},
}

// BuildResources returns the K8s objects for the given preset.
// Caller must set controller references before creating them.
func BuildResources(preset, namespace, name string, opts BuildOpts) ([]client.Object, error) {
	meta, ok := Presets[preset]
	if !ok {
		return nil, fmt.Errorf("unknown preset %q", preset)
	}

	storage := opts.Storage
	if storage == "" {
		storage = meta.DefaultStorage
	}

	switch preset {
	case "postgres":
		return buildPostgres(namespace, name, opts.Password, storage), nil
	case "mysql":
		return buildMysql(namespace, name, opts.Password, storage), nil
	case "mongodb":
		return buildMongodb(namespace, name, opts.Password, storage), nil
	case "redis":
		return buildRedis(namespace, name), nil
	case "nats":
		return buildNats(namespace, name), nil
	case "rabbitmq":
		return buildRabbitmq(namespace, name, opts.Password), nil
	case "elasticsearch":
		return buildElasticsearch(namespace, name, storage), nil
	case "minio":
		return buildMinio(namespace, name, opts.Password, storage), nil
	}
	return nil, fmt.Errorf("unknown preset %q", preset)
}

// BuildCredentials returns the Secret object for presets that need a password.
// Returns nil if the preset doesn't need credentials.
func BuildCredentials(preset, namespace, name, password string) *corev1.Secret {
	host := fmt.Sprintf("%s.%s.svc.cluster.local", name, namespace)
	var data map[string][]byte

	switch preset {
	case "postgres":
		data = map[string][]byte{
			"POSTGRES_USER":     []byte("postgres"),
			"POSTGRES_PASSWORD": []byte(password),
			"POSTGRES_DB":       []byte(name),
			"POSTGRES_HOST":     []byte(host),
			"POSTGRES_PORT":     []byte("5432"),
			"DATABASE_URL":      []byte(fmt.Sprintf("postgres://postgres:%s@%s:5432/%s", password, host, name)),
		}
	case "mysql":
		data = map[string][]byte{
			"MYSQL_ROOT_PASSWORD": []byte(password),
			"MYSQL_HOST":          []byte(host),
			"MYSQL_PORT":          []byte("3306"),
			"DATABASE_URL":        []byte(fmt.Sprintf("mysql://root:%s@%s:3306/%s", password, host, name)),
		}
	case "mongodb":
		data = map[string][]byte{
			"MONGO_INITDB_ROOT_USERNAME": []byte("admin"),
			"MONGO_INITDB_ROOT_PASSWORD": []byte(password),
			"MONGO_HOST":                 []byte(host),
			"MONGO_PORT":                 []byte("27017"),
			"MONGODB_URL":                []byte(fmt.Sprintf("mongodb://admin:%s@%s:27017", password, host)),
		}
	case "rabbitmq":
		data = map[string][]byte{
			"RABBITMQ_DEFAULT_USER": []byte("admin"),
			"RABBITMQ_DEFAULT_PASS": []byte(password),
			"RABBITMQ_HOST":         []byte(host),
			"RABBITMQ_PORT":         []byte("5672"),
			"RABBITMQ_URL":          []byte(fmt.Sprintf("amqp://admin:%s@%s:5672", password, host)),
		}
	case "minio":
		data = map[string][]byte{
			"MINIO_ROOT_USER":     []byte("admin"),
			"MINIO_ROOT_PASSWORD": []byte(password),
			"MINIO_HOST":          []byte(host),
			"MINIO_PORT":          []byte("9000"),
			"MINIO_ENDPOINT":      []byte(fmt.Sprintf("http://%s:9000", host)),
		}
	default:
		return nil
	}

	return &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{
			Name:      name + "-credentials",
			Namespace: namespace,
		},
		Data: data,
	}
}

func labels(name string) map[string]string {
	return map[string]string{
		"app.kubernetes.io/name":       name,
		"app.kubernetes.io/managed-by": "devhub",
	}
}

func pvc(namespace, name, storage string) *corev1.PersistentVolumeClaim {
	return &corev1.PersistentVolumeClaim{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: namespace},
		Spec: corev1.PersistentVolumeClaimSpec{
			AccessModes: []corev1.PersistentVolumeAccessMode{corev1.ReadWriteOnce},
			Resources: corev1.VolumeResourceRequirements{
				Requests: corev1.ResourceList{
					corev1.ResourceStorage: resource.MustParse(storage),
				},
			},
		},
	}
}

func svc(namespace, name string, ports []corev1.ServicePort) *corev1.Service {
	return &corev1.Service{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: namespace},
		Spec: corev1.ServiceSpec{
			Selector: labels(name),
			Ports:    ports,
		},
	}
}

func pvcVolume(name string) corev1.Volume {
	return corev1.Volume{
		Name: name + "-data",
		VolumeSource: corev1.VolumeSource{
			PersistentVolumeClaim: &corev1.PersistentVolumeClaimVolumeSource{ClaimName: name},
		},
	}
}

// ---- postgres ----

func buildPostgres(ns, name, password, storage string) []client.Object {
	deploy := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns},
		Spec: appsv1.DeploymentSpec{
			Selector: &metav1.LabelSelector{MatchLabels: labels(name)},
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{Labels: labels(name)},
				Spec: corev1.PodSpec{
					Containers: []corev1.Container{{
						Name:  "postgres",
						Image: "postgres:16",
						Env: []corev1.EnvVar{
							{Name: "POSTGRES_PASSWORD", Value: password},
							{Name: "POSTGRES_DB", Value: name},
							{Name: "PGDATA", Value: "/var/lib/postgresql/data/pgdata"},
						},
						Ports:        []corev1.ContainerPort{{ContainerPort: 5432}},
						VolumeMounts: []corev1.VolumeMount{{Name: name + "-data", MountPath: "/var/lib/postgresql/data"}},
					}},
					Volumes: []corev1.Volume{pvcVolume(name)},
				},
			},
		},
	}
	service := svc(ns, name, []corev1.ServicePort{{Port: 5432, TargetPort: intstr.FromInt32(5432)}})
	return []client.Object{pvc(ns, name, storage), deploy, service}
}

// ---- mysql ----

func buildMysql(ns, name, password, storage string) []client.Object {
	deploy := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns},
		Spec: appsv1.DeploymentSpec{
			Selector: &metav1.LabelSelector{MatchLabels: labels(name)},
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{Labels: labels(name)},
				Spec: corev1.PodSpec{
					Containers: []corev1.Container{{
						Name:  "mysql",
						Image: "mysql:8",
						Env: []corev1.EnvVar{
							{Name: "MYSQL_ROOT_PASSWORD", Value: password},
							{Name: "MYSQL_DATABASE", Value: name},
						},
						Ports:        []corev1.ContainerPort{{ContainerPort: 3306}},
						VolumeMounts: []corev1.VolumeMount{{Name: name + "-data", MountPath: "/var/lib/mysql"}},
					}},
					Volumes: []corev1.Volume{pvcVolume(name)},
				},
			},
		},
	}
	service := svc(ns, name, []corev1.ServicePort{{Port: 3306, TargetPort: intstr.FromInt32(3306)}})
	return []client.Object{pvc(ns, name, storage), deploy, service}
}

// ---- mongodb ----

func buildMongodb(ns, name, password, storage string) []client.Object {
	deploy := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns},
		Spec: appsv1.DeploymentSpec{
			Selector: &metav1.LabelSelector{MatchLabels: labels(name)},
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{Labels: labels(name)},
				Spec: corev1.PodSpec{
					Containers: []corev1.Container{{
						Name:  "mongodb",
						Image: "mongo:7",
						Env: []corev1.EnvVar{
							{Name: "MONGO_INITDB_ROOT_USERNAME", Value: "admin"},
							{Name: "MONGO_INITDB_ROOT_PASSWORD", Value: password},
						},
						Ports:        []corev1.ContainerPort{{ContainerPort: 27017}},
						VolumeMounts: []corev1.VolumeMount{{Name: name + "-data", MountPath: "/data/db"}},
					}},
					Volumes: []corev1.Volume{pvcVolume(name)},
				},
			},
		},
	}
	service := svc(ns, name, []corev1.ServicePort{{Port: 27017, TargetPort: intstr.FromInt32(27017)}})
	return []client.Object{pvc(ns, name, storage), deploy, service}
}

// ---- redis ----

func buildRedis(ns, name string) []client.Object {
	deploy := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns},
		Spec: appsv1.DeploymentSpec{
			Selector: &metav1.LabelSelector{MatchLabels: labels(name)},
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{Labels: labels(name)},
				Spec: corev1.PodSpec{
					Containers: []corev1.Container{{
						Name:  "redis",
						Image: "redis:7",
						Ports: []corev1.ContainerPort{{ContainerPort: 6379}},
					}},
				},
			},
		},
	}
	service := svc(ns, name, []corev1.ServicePort{{Port: 6379, TargetPort: intstr.FromInt32(6379)}})
	return []client.Object{deploy, service}
}

// ---- nats ----

func buildNats(ns, name string) []client.Object {
	deploy := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns},
		Spec: appsv1.DeploymentSpec{
			Selector: &metav1.LabelSelector{MatchLabels: labels(name)},
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{Labels: labels(name)},
				Spec: corev1.PodSpec{
					Containers: []corev1.Container{{
						Name:  "nats",
						Image: "nats:2",
						Ports: []corev1.ContainerPort{
							{ContainerPort: 4222},
							{ContainerPort: 8222},
						},
					}},
				},
			},
		},
	}
	service := svc(ns, name, []corev1.ServicePort{
		{Name: "client", Port: 4222, TargetPort: intstr.FromInt32(4222)},
		{Name: "monitoring", Port: 8222, TargetPort: intstr.FromInt32(8222)},
	})
	return []client.Object{deploy, service}
}

// ---- rabbitmq ----

func buildRabbitmq(ns, name, password string) []client.Object {
	deploy := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns},
		Spec: appsv1.DeploymentSpec{
			Selector: &metav1.LabelSelector{MatchLabels: labels(name)},
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{Labels: labels(name)},
				Spec: corev1.PodSpec{
					Containers: []corev1.Container{{
						Name:  "rabbitmq",
						Image: "rabbitmq:3-management",
						Env: []corev1.EnvVar{
							{Name: "RABBITMQ_DEFAULT_USER", Value: "admin"},
							{Name: "RABBITMQ_DEFAULT_PASS", Value: password},
						},
						Ports: []corev1.ContainerPort{
							{ContainerPort: 5672},
							{ContainerPort: 15672},
						},
					}},
				},
			},
		},
	}
	service := svc(ns, name, []corev1.ServicePort{
		{Name: "amqp", Port: 5672, TargetPort: intstr.FromInt32(5672)},
		{Name: "management", Port: 15672, TargetPort: intstr.FromInt32(15672)},
	})
	return []client.Object{deploy, service}
}

// ---- elasticsearch ----

func buildElasticsearch(ns, name, storage string) []client.Object {
	deploy := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns},
		Spec: appsv1.DeploymentSpec{
			Selector: &metav1.LabelSelector{MatchLabels: labels(name)},
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{Labels: labels(name)},
				Spec: corev1.PodSpec{
					Containers: []corev1.Container{{
						Name:  "elasticsearch",
						Image: "elasticsearch:8.13.0",
						Env: []corev1.EnvVar{
							{Name: "discovery.type", Value: "single-node"},
							{Name: "xpack.security.enabled", Value: "false"},
						},
						Ports: []corev1.ContainerPort{
							{ContainerPort: 9200},
							{ContainerPort: 9300},
						},
						VolumeMounts: []corev1.VolumeMount{{Name: name + "-data", MountPath: "/usr/share/elasticsearch/data"}},
					}},
					Volumes: []corev1.Volume{pvcVolume(name)},
				},
			},
		},
	}
	service := svc(ns, name, []corev1.ServicePort{
		{Name: "http", Port: 9200, TargetPort: intstr.FromInt32(9200)},
		{Name: "transport", Port: 9300, TargetPort: intstr.FromInt32(9300)},
	})
	return []client.Object{pvc(ns, name, storage), deploy, service}
}

// ---- minio ----

func buildMinio(ns, name, password, storage string) []client.Object {
	deploy := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns},
		Spec: appsv1.DeploymentSpec{
			Selector: &metav1.LabelSelector{MatchLabels: labels(name)},
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{Labels: labels(name)},
				Spec: corev1.PodSpec{
					Containers: []corev1.Container{{
						Name:  "minio",
						Image: "minio/minio:RELEASE.2024-01-16T16-07-38Z",
						Args:  []string{"server", "/data", "--console-address", ":9001"},
						Env: []corev1.EnvVar{
							{Name: "MINIO_ROOT_USER", Value: "admin"},
							{Name: "MINIO_ROOT_PASSWORD", Value: password},
						},
						Ports: []corev1.ContainerPort{
							{ContainerPort: 9000},
							{ContainerPort: 9001},
						},
						VolumeMounts: []corev1.VolumeMount{{Name: name + "-data", MountPath: "/data"}},
					}},
					Volumes: []corev1.Volume{pvcVolume(name)},
				},
			},
		},
	}
	service := svc(ns, name, []corev1.ServicePort{
		{Name: "api", Port: 9000, TargetPort: intstr.FromInt32(9000)},
		{Name: "console", Port: 9001, TargetPort: intstr.FromInt32(9001)},
	})
	return []client.Object{pvc(ns, name, storage), deploy, service}
}
```

- [ ] **Step 2: Verify it compiles**

```bash
cd apps/operator && go build ./internal/templates/...
```

Expected: no output (success).

- [ ] **Step 3: Commit**

```bash
git add apps/operator/internal/templates/
git commit -m "feat(operator): add builtin preset builders for 8 service templates"
```

---

## Task 5: AppInstance Reconciler

**Files:**
- Create: `apps/operator/internal/controller/appinstance_controller.go`

The reconciler reads the referenced AppTemplate, generates a password if needed, builds K8s objects via `templates.BuildResources`, creates them with owner references (cascade delete), and manages status.

- [ ] **Step 1: Create the controller**

```go
// apps/operator/internal/controller/appinstance_controller.go
package controller

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"fmt"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	logf "sigs.k8s.io/controller-runtime/pkg/log"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	"github.com/srkn0/devhub-operator/internal/templates"
)

const (
	appInstanceFinalizer     = "appinstance.devhub.srkn.me/finalizer"
	typeAvailableAppInstance = "Available"
	typeDegradedAppInstance  = "Degraded"
)

type AppInstanceReconciler struct {
	client.Client
	Scheme   *runtime.Scheme
	Recorder record.EventRecorder
}

// +kubebuilder:rbac:groups=devhub.srkn.me,resources=appinstances,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=appinstances/status,verbs=get;update;patch
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=appinstances/finalizers,verbs=update
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=apptemplates,verbs=get;list;watch
// +kubebuilder:rbac:groups=apps,resources=deployments,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=services,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=persistentvolumeclaims,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=secrets,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=events,verbs=create;patch

func (r *AppInstanceReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	log := logf.FromContext(ctx)

	instance := &devhubv1alpha1.AppInstance{}
	if err := r.Get(ctx, req.NamespacedName, instance); err != nil {
		if apierrors.IsNotFound(err) {
			return ctrl.Result{}, nil
		}
		return ctrl.Result{}, err
	}

	if len(instance.Status.Conditions) == 0 {
		meta.SetStatusCondition(&instance.Status.Conditions, metav1.Condition{
			Type:    typeAvailableAppInstance,
			Status:  metav1.ConditionUnknown,
			Reason:  "Reconciling",
			Message: "Starting reconciliation",
		})
		instance.Status.Phase = "Provisioning"
		if err := r.Status().Update(ctx, instance); err != nil {
			return ctrl.Result{}, err
		}
		if err := r.Get(ctx, req.NamespacedName, instance); err != nil {
			return ctrl.Result{}, err
		}
	}

	if instance.GetDeletionTimestamp() != nil {
		if controllerutil.ContainsFinalizer(instance, appInstanceFinalizer) {
			instance.Status.Phase = "Terminating"
			_ = r.Status().Update(ctx, instance)
			controllerutil.RemoveFinalizer(instance, appInstanceFinalizer)
			return ctrl.Result{}, r.Update(ctx, instance)
		}
		return ctrl.Result{}, nil
	}

	if !controllerutil.ContainsFinalizer(instance, appInstanceFinalizer) {
		controllerutil.AddFinalizer(instance, appInstanceFinalizer)
		if err := r.Update(ctx, instance); err != nil {
			return ctrl.Result{}, err
		}
	}

	// Fetch referenced AppTemplate
	tmpl := &devhubv1alpha1.AppTemplate{}
	if err := r.Get(ctx, types.NamespacedName{Name: instance.Spec.TemplateRef}, tmpl); err != nil {
		if apierrors.IsNotFound(err) {
			meta.SetStatusCondition(&instance.Status.Conditions, metav1.Condition{
				Type:    typeAvailableAppInstance,
				Status:  metav1.ConditionFalse,
				Reason:  "TemplateNotFound",
				Message: fmt.Sprintf("AppTemplate %q not found", instance.Spec.TemplateRef),
			})
			instance.Status.Phase = "Failed"
			return ctrl.Result{}, r.Status().Update(ctx, instance)
		}
		return ctrl.Result{}, err
	}

	if tmpl.Spec.Source.Builtin == nil {
		meta.SetStatusCondition(&instance.Status.Conditions, metav1.Condition{
			Type:    typeAvailableAppInstance,
			Status:  metav1.ConditionFalse,
			Reason:  "UnsupportedSource",
			Message: "Only builtin source type is supported in Slice 2",
		})
		instance.Status.Phase = "Failed"
		return ctrl.Result{}, r.Status().Update(ctx, instance)
	}

	preset := tmpl.Spec.Source.Builtin.Preset

	// Get or create credentials secret
	var password string
	if tmpl.Spec.NeedsPassword {
		secretName := instance.Name + "-credentials"
		existing := &corev1.Secret{}
		err := r.Get(ctx, types.NamespacedName{Name: secretName, Namespace: instance.Namespace}, existing)
		if apierrors.IsNotFound(err) {
			password = generatePassword(24)
			secret := templates.BuildCredentials(preset, instance.Namespace, instance.Name, password)
			if secret != nil {
				if err := ctrl.SetControllerReference(instance, secret, r.Scheme); err != nil {
					return ctrl.Result{}, err
				}
				if err := r.Create(ctx, secret); err != nil && !apierrors.IsAlreadyExists(err) {
					return ctrl.Result{}, err
				}
			}
			instance.Status.CredentialsSecret = secretName
		} else if err != nil {
			return ctrl.Result{}, err
		} else {
			// Secret already exists — read password back so Deployment env is consistent
			if pw, ok := existing.Data["POSTGRES_PASSWORD"]; ok {
				password = string(pw)
			} else if pw, ok := existing.Data["MYSQL_ROOT_PASSWORD"]; ok {
				password = string(pw)
			} else if pw, ok := existing.Data["MONGO_INITDB_ROOT_PASSWORD"]; ok {
				password = string(pw)
			} else if pw, ok := existing.Data["RABBITMQ_DEFAULT_PASS"]; ok {
				password = string(pw)
			} else if pw, ok := existing.Data["MINIO_ROOT_PASSWORD"]; ok {
				password = string(pw)
			}
			instance.Status.CredentialsSecret = secretName
		}
	}

	// Build and create/ensure K8s objects
	objs, err := templates.BuildResources(preset, instance.Namespace, instance.Name, templates.BuildOpts{
		Password: password,
		Storage:  instance.Spec.Storage,
	})
	if err != nil {
		meta.SetStatusCondition(&instance.Status.Conditions, metav1.Condition{
			Type:    typeAvailableAppInstance,
			Status:  metav1.ConditionFalse,
			Reason:  "BuildFailed",
			Message: err.Error(),
		})
		instance.Status.Phase = "Failed"
		return ctrl.Result{}, r.Status().Update(ctx, instance)
	}

	for _, obj := range objs {
		if err := ctrl.SetControllerReference(instance, obj, r.Scheme); err != nil {
			return ctrl.Result{}, err
		}
		if err := r.Create(ctx, obj); err != nil && !apierrors.IsAlreadyExists(err) {
			log.Error(err, "Failed to create resource", "kind", obj.GetObjectKind().GroupVersionKind().Kind)
			meta.SetStatusCondition(&instance.Status.Conditions, metav1.Condition{
				Type:    typeAvailableAppInstance,
				Status:  metav1.ConditionFalse,
				Reason:  "CreateFailed",
				Message: err.Error(),
			})
			instance.Status.Phase = "Failed"
			return ctrl.Result{}, r.Status().Update(ctx, instance)
		}
	}

	// Check Deployment readiness
	deploy := &appsv1.Deployment{}
	if err := r.Get(ctx, types.NamespacedName{Name: instance.Name, Namespace: instance.Namespace}, deploy); err == nil {
		ready := deploy.Status.ReadyReplicas > 0
		instance.Status.Ready = ready
		if ready {
			instance.Status.Phase = "Ready"
			meta.SetStatusCondition(&instance.Status.Conditions, metav1.Condition{
				Type:    typeAvailableAppInstance,
				Status:  metav1.ConditionTrue,
				Reason:  "DeploymentReady",
				Message: "Deployment is ready",
			})
		} else {
			instance.Status.Phase = "Provisioning"
		}
	}

	if err := r.Status().Update(ctx, instance); err != nil {
		return ctrl.Result{}, err
	}

	// Requeue to pick up Deployment readiness changes
	return ctrl.Result{RequeueAfter: 10_000_000_000}, nil // 10s
}

func (r *AppInstanceReconciler) SetupWithManager(mgr ctrl.Manager) error {
	return ctrl.NewControllerManagedBy(mgr).
		For(&devhubv1alpha1.AppInstance{}).
		Owns(&appsv1.Deployment{}).
		Owns(&corev1.Service{}).
		Owns(&corev1.PersistentVolumeClaim{}).
		Owns(&corev1.Secret{}).
		Complete(r)
}

func generatePassword(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return base64.URLEncoding.EncodeToString(b)[:n]
}
```

- [ ] **Step 2: Verify it compiles**

```bash
cd apps/operator && go build ./internal/controller/...
```

Expected: no output (success).

- [ ] **Step 3: Commit**

```bash
git add apps/operator/internal/controller/appinstance_controller.go
git commit -m "feat(operator): add AppInstance reconciler with builtin preset support"
```

---

## Task 6: AppTemplate Reconciler

**Files:**
- Create: `apps/operator/internal/controller/apptemplate_controller.go`

Validates the preset name and sets the Available condition. No K8s resources are created by this reconciler — it's purely a validation gate.

- [ ] **Step 1: Create the controller**

```go
// apps/operator/internal/controller/apptemplate_controller.go
package controller

import (
	"context"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	"github.com/srkn0/devhub-operator/internal/templates"
)

type AppTemplateReconciler struct {
	client.Client
	Scheme   *runtime.Scheme
	Recorder record.EventRecorder
}

// +kubebuilder:rbac:groups=devhub.srkn.me,resources=apptemplates,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=apptemplates/status,verbs=get;update;patch
// +kubebuilder:rbac:groups=core,resources=events,verbs=create;patch

func (r *AppTemplateReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	tmpl := &devhubv1alpha1.AppTemplate{}
	if err := r.Get(ctx, req.NamespacedName, tmpl); err != nil {
		if apierrors.IsNotFound(err) {
			return ctrl.Result{}, nil
		}
		return ctrl.Result{}, err
	}

	var condition metav1.Condition
	if tmpl.Spec.Source.Builtin != nil {
		if _, ok := templates.Presets[tmpl.Spec.Source.Builtin.Preset]; ok {
			condition = metav1.Condition{
				Type:    "Available",
				Status:  metav1.ConditionTrue,
				Reason:  "ValidPreset",
				Message: "Builtin preset is valid",
			}
		} else {
			condition = metav1.Condition{
				Type:    "Available",
				Status:  metav1.ConditionFalse,
				Reason:  "UnknownPreset",
				Message: "Unknown builtin preset: " + tmpl.Spec.Source.Builtin.Preset,
			}
		}
	} else {
		condition = metav1.Condition{
			Type:    "Available",
			Status:  metav1.ConditionFalse,
			Reason:  "NoSource",
			Message: "No source type specified",
		}
	}

	meta.SetStatusCondition(&tmpl.Status.Conditions, condition)
	return ctrl.Result{}, r.Status().Update(ctx, tmpl)
}

func (r *AppTemplateReconciler) SetupWithManager(mgr ctrl.Manager) error {
	return ctrl.NewControllerManagedBy(mgr).
		For(&devhubv1alpha1.AppTemplate{}).
		Complete(r)
}
```

- [ ] **Step 2: Verify it compiles**

```bash
cd apps/operator && go build ./internal/controller/...
```

Expected: no output (success).

- [ ] **Step 3: Commit**

```bash
git add apps/operator/internal/controller/apptemplate_controller.go
git commit -m "feat(operator): add AppTemplate reconciler (validation)"
```

---

## Task 7: Register Controllers in main.go

**Files:**
- Modify: `apps/operator/cmd/main.go`

- [ ] **Step 1: Add controller registrations after the DeveloperEnvironment block (around line 220)**

Find the `// +kubebuilder:scaffold:builder` comment and add before it:

```go
	if err := (&controller.AppTemplateReconciler{
		Client:   mgr.GetClient(),
		Scheme:   mgr.GetScheme(),
		Recorder: mgr.GetEventRecorderFor("apptemplate-controller"),
	}).SetupWithManager(mgr); err != nil {
		setupLog.Error(err, "unable to create controller", "controller", "AppTemplate")
		os.Exit(1)
	}
	if err := (&controller.AppInstanceReconciler{
		Client:   mgr.GetClient(),
		Scheme:   mgr.GetScheme(),
		Recorder: mgr.GetEventRecorderFor("appinstance-controller"),
	}).SetupWithManager(mgr); err != nil {
		setupLog.Error(err, "unable to create controller", "controller", "AppInstance")
		os.Exit(1)
	}
```

- [ ] **Step 2: Regenerate RBAC manifests**

```bash
cd apps/operator && make manifests
```

Expected: updated `config/rbac/role.yaml` with new RBAC rules for apptemplates and appinstances.

- [ ] **Step 3: Build to verify**

```bash
cd apps/operator && go build ./cmd/...
```

Expected: no output (success).

- [ ] **Step 4: Commit**

```bash
git add apps/operator/cmd/main.go apps/operator/config/rbac/
git commit -m "feat(operator): register AppTemplate and AppInstance controllers"
```

---

## Task 8: K8s Constants + API Routing Setup

**Files:**
- Modify: `packages/api/src/k8s-constants.ts`
- Modify: `packages/api/src/routers/index.ts`

- [ ] **Step 1: Add AppTemplate and AppInstance constants**

```typescript
// packages/api/src/k8s-constants.ts
export const DEVENV_GROUP = "devhub.srkn.me";
export const DEVENV_VERSION = "v1alpha1";
export const DEVENV_PLURAL = "developerenvironments";

export const APPTEMPLATE_GROUP = "devhub.srkn.me";
export const APPTEMPLATE_VERSION = "v1alpha1";
export const APPTEMPLATE_PLURAL = "apptemplates";

export const APPINSTANCE_GROUP = "devhub.srkn.me";
export const APPINSTANCE_VERSION = "v1alpha1";
export const APPINSTANCE_PLURAL = "appinstances";
```

- [ ] **Step 2: Verify no TypeScript errors**

```bash
cd packages/api && pnpm check-types
```

Expected: no errors.

---

## Task 9: appTemplates tRPC Router

**Files:**
- Create: `packages/api/src/routers/app-templates.ts`

`list` is open to any authenticated user. `create` and `delete` require the platform admin role (use `adminProcedure`).

- [ ] **Step 1: Create the router**

```typescript
// packages/api/src/routers/app-templates.ts
import { TRPCError } from "@trpc/server";
import z from "zod";

import { adminProcedure, protectedProcedure, router } from "../index";
import {
  APPTEMPLATE_GROUP,
  APPTEMPLATE_PLURAL,
  APPTEMPLATE_VERSION,
} from "../k8s-constants";

interface AppTemplateObject {
  metadata: { name: string; creationTimestamp: string };
  spec: {
    displayName: string;
    description?: string;
    needsPassword?: boolean;
    source: {
      builtin?: { preset: string };
    };
  };
  status?: {
    conditions?: Array<{ type: string; status: string; message?: string }>;
  };
}

interface AppTemplateList {
  items: AppTemplateObject[];
}

const VALID_PRESETS = [
  "postgres",
  "redis",
  "mongodb",
  "mysql",
  "nats",
  "rabbitmq",
  "elasticsearch",
  "minio",
] as const;

export const appTemplatesRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    try {
      const { body } = await ctx.k8sCustomObjects.listClusterCustomObject(
        APPTEMPLATE_GROUP,
        APPTEMPLATE_VERSION,
        APPTEMPLATE_PLURAL,
      );
      const list = body as unknown as AppTemplateList;
      return list.items.map((t) => ({
        name: t.metadata.name,
        displayName: t.spec.displayName,
        description: t.spec.description ?? "",
        needsPassword: t.spec.needsPassword ?? false,
        preset: t.spec.source.builtin?.preset ?? "",
        createdAt: t.metadata.creationTimestamp,
        available:
          t.status?.conditions?.find((c) => c.type === "Available")?.status ===
          "True",
      }));
    } catch (err) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Failed to list AppTemplates",
        cause: err,
      });
    }
  }),

  create: adminProcedure
    .input(
      z.object({
        name: z.string().regex(/^[a-z0-9-]+$/, "lowercase alphanumeric and hyphens only"),
        displayName: z.string().min(1),
        description: z.string().optional(),
        preset: z.enum(VALID_PRESETS),
        needsPassword: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const meta = {
        postgres: { needsPassword: true },
        mysql: { needsPassword: true },
        mongodb: { needsPassword: true },
        redis: { needsPassword: false },
        nats: { needsPassword: false },
        rabbitmq: { needsPassword: true },
        elasticsearch: { needsPassword: false },
        minio: { needsPassword: true },
      };

      const body = {
        apiVersion: `${APPTEMPLATE_GROUP}/${APPTEMPLATE_VERSION}`,
        kind: "AppTemplate",
        metadata: { name: input.name },
        spec: {
          displayName: input.displayName,
          description: input.description,
          needsPassword: input.needsPassword ?? meta[input.preset].needsPassword,
          source: { builtin: { preset: input.preset } },
        },
      };

      try {
        await ctx.k8sCustomObjects.createClusterCustomObject(
          APPTEMPLATE_GROUP,
          APPTEMPLATE_VERSION,
          APPTEMPLATE_PLURAL,
          body,
        );
        return { name: input.name };
      } catch (err: any) {
        if (err?.body?.reason === "AlreadyExists") {
          throw new TRPCError({
            code: "CONFLICT",
            message: `AppTemplate "${input.name}" already exists`,
          });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to create AppTemplate",
          cause: err,
        });
      }
    }),

  delete: adminProcedure
    .input(z.object({ name: z.string() }))
    .mutation(async ({ ctx, input }) => {
      try {
        await ctx.k8sCustomObjects.deleteClusterCustomObject(
          APPTEMPLATE_GROUP,
          APPTEMPLATE_VERSION,
          APPTEMPLATE_PLURAL,
          input.name,
        );
        return { name: input.name };
      } catch (err: any) {
        if (err?.body?.reason === "NotFound") {
          throw new TRPCError({ code: "NOT_FOUND", message: "AppTemplate not found" });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to delete AppTemplate",
          cause: err,
        });
      }
    }),
});
```

- [ ] **Step 2: Verify types**

```bash
cd packages/api && pnpm check-types
```

Expected: no errors.

---

## Task 10: appInstances tRPC Router

**Files:**
- Create: `packages/api/src/routers/app-instances.ts`

All procedures require an active organization in the session. The namespace is derived as `"devhub-" + envName`.

- [ ] **Step 1: Create the router**

```typescript
// packages/api/src/routers/app-instances.ts
import prisma from "@devhub/db";
import { TRPCError } from "@trpc/server";
import z from "zod";

import { protectedProcedure, router } from "../index";
import {
  APPINSTANCE_GROUP,
  APPINSTANCE_PLURAL,
  APPINSTANCE_VERSION,
} from "../k8s-constants";

interface AppInstanceObject {
  metadata: { name: string; namespace: string; creationTimestamp: string };
  spec: { templateRef: string; storage?: string };
  status?: {
    phase?: string;
    ready?: boolean;
    credentialsSecret?: string;
    conditions?: Array<{ type: string; status: string; message?: string }>;
  };
}

interface AppInstanceList {
  items: AppInstanceObject[];
}

async function getActiveNamespace(
  activeOrganizationId: string | null | undefined,
): Promise<string> {
  if (!activeOrganizationId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "No active environment. Switch to an environment first.",
    });
  }
  const env = await prisma.environment.findUnique({
    where: { orgId: activeOrganizationId },
  });
  if (!env) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Active environment not found in database",
    });
  }
  return `devhub-${env.envName}`;
}

export const appInstancesRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    const namespace = await getActiveNamespace(
      ctx.session.session.activeOrganizationId,
    );
    try {
      const { body } = await ctx.k8sCustomObjects.listNamespacedCustomObject(
        APPINSTANCE_GROUP,
        APPINSTANCE_VERSION,
        namespace,
        APPINSTANCE_PLURAL,
      );
      const list = body as unknown as AppInstanceList;
      return list.items.map((i) => ({
        name: i.metadata.name,
        namespace: i.metadata.namespace,
        templateRef: i.spec.templateRef,
        storage: i.spec.storage ?? "",
        phase: i.status?.phase ?? "Unknown",
        ready: i.status?.ready ?? false,
        credentialsSecret: i.status?.credentialsSecret ?? "",
        createdAt: i.metadata.creationTimestamp,
      }));
    } catch (err) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Failed to list AppInstances",
        cause: err,
      });
    }
  }),

  create: protectedProcedure
    .input(
      z.object({
        name: z.string().regex(/^[a-z0-9-]+$/, "lowercase alphanumeric and hyphens only"),
        templateRef: z.string(),
        storage: z.string().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const namespace = await getActiveNamespace(
        ctx.session.session.activeOrganizationId,
      );

      const body = {
        apiVersion: `${APPINSTANCE_GROUP}/${APPINSTANCE_VERSION}`,
        kind: "AppInstance",
        metadata: { name: input.name, namespace },
        spec: {
          templateRef: input.templateRef,
          ...(input.storage ? { storage: input.storage } : {}),
        },
      };

      try {
        await ctx.k8sCustomObjects.createNamespacedCustomObject(
          APPINSTANCE_GROUP,
          APPINSTANCE_VERSION,
          namespace,
          APPINSTANCE_PLURAL,
          body,
        );
        return { name: input.name, namespace };
      } catch (err: any) {
        if (err?.body?.reason === "AlreadyExists") {
          throw new TRPCError({
            code: "CONFLICT",
            message: `AppInstance "${input.name}" already exists`,
          });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to create AppInstance",
          cause: err,
        });
      }
    }),

  delete: protectedProcedure
    .input(z.object({ name: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const namespace = await getActiveNamespace(
        ctx.session.session.activeOrganizationId,
      );
      try {
        await ctx.k8sCustomObjects.deleteNamespacedCustomObject(
          APPINSTANCE_GROUP,
          APPINSTANCE_VERSION,
          namespace,
          APPINSTANCE_PLURAL,
          input.name,
        );
        return { name: input.name };
      } catch (err: any) {
        if (err?.body?.reason === "NotFound") {
          throw new TRPCError({ code: "NOT_FOUND", message: "AppInstance not found" });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to delete AppInstance",
          cause: err,
        });
      }
    }),

  getCredentials: protectedProcedure
    .input(z.object({ name: z.string() }))
    .query(async ({ ctx, input }) => {
      const namespace = await getActiveNamespace(
        ctx.session.session.activeOrganizationId,
      );
      const secretName = `${input.name}-credentials`;
      try {
        const { body } = await ctx.k8sCoreV1.readNamespacedSecret(
          secretName,
          namespace,
        );
        const secret = body as { data?: Record<string, string> };
        if (!secret.data) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Credentials secret has no data",
          });
        }
        // Decode base64 values
        const decoded: Record<string, string> = {};
        for (const [k, v] of Object.entries(secret.data)) {
          decoded[k] = Buffer.from(v, "base64").toString("utf8");
        }
        return decoded;
      } catch (err: any) {
        if (err instanceof TRPCError) throw err;
        if (err?.body?.reason === "NotFound") {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "No credentials found for this instance",
          });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to fetch credentials",
          cause: err,
        });
      }
    }),
});
```

- [ ] **Step 2: Verify types**

```bash
cd packages/api && pnpm check-types
```

Expected: no errors.

---

## Task 11: Register New Routers

**Files:**
- Modify: `packages/api/src/routers/index.ts`

- [ ] **Step 1: Add appTemplate and appInstance routers**

```typescript
// packages/api/src/routers/index.ts
import { protectedProcedure, publicProcedure, router } from "../index";
import { appInstancesRouter } from "./app-instances";
import { appTemplatesRouter } from "./app-templates";
import { environmentsRouter } from "./environments";
import { todoRouter } from "./todo";

export const appRouter = router({
  healthCheck: publicProcedure.query(() => {
    return "OK";
  }),
  privateData: protectedProcedure.query(({ ctx }) => {
    return {
      message: "This is private",
      user: ctx.session.user,
    };
  }),
  todo: todoRouter,
  environment: environmentsRouter,
  appTemplate: appTemplatesRouter,
  appInstance: appInstancesRouter,
});
export type AppRouter = typeof appRouter;
```

- [ ] **Step 2: Verify types**

```bash
cd packages/api && pnpm check-types
```

Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add packages/api/src/
git commit -m "feat(api): add appTemplates and appInstances tRPC routers"
```

---

## Task 12: /templates Web Page

**Files:**
- Create: `apps/web/src/app/templates/page.tsx`
- Create: `apps/web/src/app/templates/templates-client.tsx`

Admin-only page. Lists all AppTemplates, allows creating new ones with a modal.

- [ ] **Step 1: Create the server component**

```tsx
// apps/web/src/app/templates/page.tsx
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";
import TemplatesClient from "./templates-client";

export default async function TemplatesPage() {
  const session = await authClient.getSession({
    fetchOptions: { headers: await headers(), throw: true },
  });
  if (!session?.user) redirect("/login");
  if ((session.user as { role?: string }).role !== "admin") redirect("/dashboard");

  return (
    <div className="p-6">
      <h1 className="mb-4 text-2xl font-bold">App Templates</h1>
      <TemplatesClient />
    </div>
  );
}
```

- [ ] **Step 2: Create the client component**

```tsx
// apps/web/src/app/templates/templates-client.tsx
"use client";

import { Button } from "@devhub/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@devhub/ui/components/card";
import { Input } from "@devhub/ui/components/input";
import { Label } from "@devhub/ui/components/label";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { trpc } from "@/utils/trpc";

const PRESETS = [
  "postgres",
  "redis",
  "mongodb",
  "mysql",
  "nats",
  "rabbitmq",
  "elasticsearch",
  "minio",
] as const;

type Preset = (typeof PRESETS)[number];

const PRESET_DEFAULTS: Record<Preset, { needsPassword: boolean }> = {
  postgres: { needsPassword: true },
  mysql: { needsPassword: true },
  mongodb: { needsPassword: true },
  redis: { needsPassword: false },
  nats: { needsPassword: false },
  rabbitmq: { needsPassword: true },
  elasticsearch: { needsPassword: false },
  minio: { needsPassword: true },
};

export default function TemplatesClient() {
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [description, setDescription] = useState("");
  const [preset, setPreset] = useState<Preset>("postgres");

  const templates = useQuery(trpc.appTemplate.list.queryOptions());

  const createMutation = useMutation(
    trpc.appTemplate.create.mutationOptions({
      onSuccess: () => {
        templates.refetch();
        setShowCreate(false);
        setName("");
        setDisplayName("");
        setDescription("");
        setPreset("postgres");
        toast.success("Template created");
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const deleteMutation = useMutation(
    trpc.appTemplate.delete.mutationOptions({
      onSuccess: () => {
        templates.refetch();
        toast.success("Template deleted");
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button onClick={() => setShowCreate(true)}>
          <Plus className="mr-2 h-4 w-4" /> New Template
        </Button>
      </div>

      {showCreate && (
        <Card>
          <CardHeader>
            <CardTitle>Create App Template</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Name (slug)</Label>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="postgres-16"
                />
              </div>
              <div>
                <Label>Display Name</Label>
                <Input
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="PostgreSQL 16"
                />
              </div>
            </div>
            <div>
              <Label>Description</Label>
              <Input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Optional description"
              />
            </div>
            <div>
              <Label>Preset</Label>
              <select
                className="mt-1 w-full rounded-md border bg-background px-3 py-2 text-sm"
                value={preset}
                onChange={(e) => setPreset(e.target.value as Preset)}
              >
                {PRESETS.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex gap-2 pt-2">
              <Button
                disabled={!name || !displayName || createMutation.isPending}
                onClick={() =>
                  createMutation.mutate({
                    name,
                    displayName,
                    description: description || undefined,
                    preset,
                    needsPassword: PRESET_DEFAULTS[preset].needsPassword,
                  })
                }
              >
                {createMutation.isPending && (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                )}
                Create
              </Button>
              <Button variant="outline" onClick={() => setShowCreate(false)}>
                Cancel
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {templates.isLoading && (
        <div className="flex items-center gap-2 text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading templates…
        </div>
      )}

      {templates.data?.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No templates yet. Create one above.
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {templates.data?.map((t) => (
          <Card key={t.name}>
            <CardHeader className="flex flex-row items-start justify-between pb-2">
              <div>
                <CardTitle className="text-base">{t.displayName}</CardTitle>
                <p className="text-xs text-muted-foreground">{t.name}</p>
              </div>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => deleteMutation.mutate({ name: t.name })}
              >
                <Trash2 className="h-4 w-4 text-destructive" />
              </Button>
            </CardHeader>
            <CardContent>
              <p className="mb-2 text-sm text-muted-foreground">{t.description}</p>
              <div className="flex flex-wrap gap-1">
                <span className="rounded bg-muted px-2 py-0.5 text-xs">{t.preset}</span>
                {t.needsPassword && (
                  <span className="rounded bg-muted px-2 py-0.5 text-xs">credentials</span>
                )}
                {!t.available && (
                  <span className="rounded bg-destructive/10 px-2 py-0.5 text-xs text-destructive">
                    unavailable
                  </span>
                )}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
```

- [ ] **Step 3: Commit**

```bash
git add apps/web/src/app/templates/
git commit -m "feat(web): add /templates page for admin AppTemplate management"
```

---

## Task 13: /dashboard Web Page

**Files:**
- Modify: `apps/web/src/app/dashboard/dashboard.tsx`

Replace the placeholder with a list of AppInstances scoped to the active environment.

- [ ] **Step 1: Replace dashboard.tsx**

```tsx
// apps/web/src/app/dashboard/dashboard.tsx
"use client";

import { Button } from "@devhub/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@devhub/ui/components/card";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ExternalLink, Loader2, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";
import { trpc } from "@/utils/trpc";

const PHASE_COLORS: Record<string, string> = {
  Ready: "text-green-600",
  Provisioning: "text-yellow-600",
  Failed: "text-destructive",
  Terminating: "text-muted-foreground",
  Unknown: "text-muted-foreground",
};

export default function Dashboard({
  session,
}: {
  session: typeof authClient.$Infer.Session;
}) {
  const activeOrgId = session.session.activeOrganizationId;
  const instances = useQuery(trpc.appInstance.list.queryOptions());

  const deleteMutation = useMutation(
    trpc.appInstance.delete.mutationOptions({
      onSuccess: (_, vars) => {
        instances.refetch();
        toast.success(`Deleted ${vars.name}`);
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  if (!activeOrgId) {
    return (
      <div className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">
        <p className="mb-2">No active environment selected.</p>
        <p className="text-sm">
          Switch to an environment using the selector in the header.
        </p>
      </div>
    );
  }

  if (instances.isLoading) {
    return (
      <div className="flex items-center gap-2 text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">App Instances</h2>
        <Button asChild>
          <Link href="/instances/new">
            <Plus className="mr-2 h-4 w-4" /> Deploy App
          </Link>
        </Button>
      </div>

      {instances.data?.length === 0 && (
        <div className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">
          <p className="mb-2">No apps deployed yet.</p>
          <Button asChild variant="outline" size="sm">
            <Link href="/instances/new">Deploy your first app</Link>
          </Button>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {instances.data?.map((inst) => (
          <Card key={inst.name}>
            <CardHeader className="flex flex-row items-start justify-between pb-2">
              <div>
                <CardTitle className="text-base">{inst.name}</CardTitle>
                <p className="text-xs text-muted-foreground">{inst.templateRef}</p>
              </div>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => deleteMutation.mutate({ name: inst.name })}
              >
                <Trash2 className="h-4 w-4 text-destructive" />
              </Button>
            </CardHeader>
            <CardContent>
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`text-sm font-medium ${PHASE_COLORS[inst.phase] ?? PHASE_COLORS.Unknown}`}
                >
                  {inst.phase}
                </span>
                {inst.credentialsSecret && (
                  <CredentialsButton name={inst.name} />
                )}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}

function CredentialsButton({ name }: { name: string }) {
  const [show, setShow] = useState(false);
  const creds = useQuery({
    ...trpc.appInstance.getCredentials.queryOptions({ name }),
    enabled: show,
  });

  return (
    <div>
      <Button variant="outline" size="sm" onClick={() => setShow((s) => !s)}>
        <ExternalLink className="mr-1 h-3 w-3" />
        {show ? "Hide" : "Credentials"}
      </Button>
      {show && creds.data && (
        <pre className="mt-2 max-h-40 overflow-auto rounded bg-muted p-2 text-xs">
          {Object.entries(creds.data)
            .map(([k, v]) => `${k}=${v}`)
            .join("\n")}
        </pre>
      )}
    </div>
  );
}
```

- [ ] **Step 2: Commit**

```bash
git add apps/web/src/app/dashboard/
git commit -m "feat(web): replace dashboard placeholder with AppInstances list"
```

---

## Task 14: /instances/new Web Page

**Files:**
- Create: `apps/web/src/app/instances/new/page.tsx`
- Create: `apps/web/src/app/instances/new/new-instance-client.tsx`

Two-step form: pick template → enter name → deploy.

- [ ] **Step 1: Create the server component**

```tsx
// apps/web/src/app/instances/new/page.tsx
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";
import NewInstanceClient from "./new-instance-client";

export default async function NewInstancePage() {
  const session = await authClient.getSession({
    fetchOptions: { headers: await headers(), throw: true },
  });
  if (!session?.user) redirect("/login");
  if (!session.session.activeOrganizationId) redirect("/environments");

  return (
    <div className="p-6">
      <h1 className="mb-4 text-2xl font-bold">Deploy App</h1>
      <NewInstanceClient />
    </div>
  );
}
```

- [ ] **Step 2: Create the client component**

```tsx
// apps/web/src/app/instances/new/new-instance-client.tsx
"use client";

import { Button } from "@devhub/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@devhub/ui/components/card";
import { Input } from "@devhub/ui/components/input";
import { Label } from "@devhub/ui/components/label";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CheckCircle2, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { trpc } from "@/utils/trpc";

export default function NewInstanceClient() {
  const router = useRouter();
  const [selectedTemplate, setSelectedTemplate] = useState<string | null>(null);
  const [instanceName, setInstanceName] = useState("");

  const templates = useQuery(trpc.appTemplate.list.queryOptions());

  const createMutation = useMutation(
    trpc.appInstance.create.mutationOptions({
      onSuccess: () => {
        toast.success(`Deploying ${instanceName}…`);
        router.push("/dashboard");
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  if (templates.isLoading) {
    return (
      <div className="flex items-center gap-2 text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading templates…
      </div>
    );
  }

  if (!templates.data?.length) {
    return (
      <p className="text-muted-foreground">
        No templates available. Ask an admin to create some.
      </p>
    );
  }

  return (
    <div className="max-w-2xl space-y-6">
      <section>
        <h2 className="mb-3 text-sm font-medium uppercase tracking-wide text-muted-foreground">
          1. Choose a template
        </h2>
        <div className="grid gap-2 sm:grid-cols-2">
          {templates.data.map((t) => (
            <button
              key={t.name}
              type="button"
              onClick={() => {
                setSelectedTemplate(t.name);
                if (!instanceName) setInstanceName(t.name);
              }}
              className={`relative rounded-lg border p-4 text-left transition-colors hover:border-primary ${
                selectedTemplate === t.name
                  ? "border-primary bg-primary/5"
                  : "border-border"
              }`}
            >
              {selectedTemplate === t.name && (
                <CheckCircle2 className="absolute right-3 top-3 h-4 w-4 text-primary" />
              )}
              <p className="font-medium">{t.displayName}</p>
              <p className="text-xs text-muted-foreground">{t.preset}</p>
            </button>
          ))}
        </div>
      </section>

      {selectedTemplate && (
        <section>
          <h2 className="mb-3 text-sm font-medium uppercase tracking-wide text-muted-foreground">
            2. Name your instance
          </h2>
          <Card>
            <CardContent className="pt-4 space-y-3">
              <div>
                <Label>Instance name</Label>
                <Input
                  value={instanceName}
                  onChange={(e) => setInstanceName(e.target.value)}
                  placeholder="my-db"
                  className="mt-1"
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  Lowercase letters, numbers, and hyphens only.
                </p>
              </div>
              <Button
                disabled={!instanceName || createMutation.isPending}
                onClick={() =>
                  createMutation.mutate({
                    name: instanceName,
                    templateRef: selectedTemplate,
                  })
                }
              >
                {createMutation.isPending && (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                )}
                Deploy
              </Button>
            </CardContent>
          </Card>
        </section>
      )}
    </div>
  );
}
```

- [ ] **Step 3: Commit**

```bash
git add apps/web/src/app/instances/
git commit -m "feat(web): add /instances/new page for deploying AppInstances"
```

---

## Task 15: CLI — devhub app Commands

**Files:**
- Create: `apps/cli/cmd/app.go`
- Create: `apps/cli/internal/forward/forward.go`

Implements `devhub app list`, `deploy`, `destroy`, `credentials`, and `forward`.

- [ ] **Step 1: Create the port-forward helper**

The CLI cannot reach K8s directly (no kubeconfig). Port-forwarding is proxied through the API via WebSocket. The server exposes `GET /portforward/:namespace/:instanceName` (added in Task 16). The CLI opens a local TCP listener and tunnels each connection through WebSocket.

```go
// apps/cli/internal/forward/forward.go
package forward

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"syscall"

	"golang.org/x/net/websocket"
)

// StartTunnel opens a local TCP listener on localPort and tunnels each connection
// through the API's WebSocket port-forward proxy at wsURL.
// wsURL example: "ws://localhost:3000/portforward/devhub-alice-dev/my-db?port=5432"
func StartTunnel(ctx context.Context, localPort int, wsURL, apiKey string) error {
	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", localPort))
	if err != nil {
		return fmt.Errorf("cannot bind port %d: %w", localPort, err)
	}
	defer ln.Close()

	fmt.Printf("Forwarding 127.0.0.1:%d → %s\n", localPort, wsURL)
	fmt.Println("Press Ctrl+C to stop")

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		select {
		case <-sigCh:
		case <-ctx.Done():
		}
		ln.Close()
	}()

	for {
		conn, err := ln.Accept()
		if err != nil {
			select {
			case <-ctx.Done():
				return nil
			default:
				return err
			}
		}
		go tunnel(conn, wsURL, apiKey)
	}
}

func tunnel(local net.Conn, wsURL, apiKey string) {
	defer local.Close()

	u, err := url.Parse(wsURL)
	if err != nil {
		fmt.Fprintf(os.Stderr, "invalid WS URL: %v\n", err)
		return
	}

	cfg, err := websocket.NewConfig(wsURL, "http://localhost")
	if err != nil {
		fmt.Fprintf(os.Stderr, "ws config error: %v\n", err)
		return
	}
	cfg.Header = http.Header{"x-api-key": []string{apiKey}}
	_ = u

	ws, err := websocket.DialConfig(cfg)
	if err != nil {
		fmt.Fprintf(os.Stderr, "ws dial error: %v\n", err)
		return
	}
	defer ws.Close()
	ws.PayloadType = websocket.BinaryFrame

	done := make(chan struct{})
	go func() {
		defer close(done)
		io.Copy(ws, local) //nolint:errcheck
	}()
	io.Copy(local, ws) //nolint:errcheck
	<-done
}
```

- [ ] **Step 2: Add golang.org/x/net/websocket dependency**

```bash
cd apps/cli && go get golang.org/x/net/websocket
```

Expected: `go.mod` updated with `golang.org/x/net`.

- [ ] **Step 3: Create app.go**

`loadClient()` is already defined in `apps/cli/cmd/env.go:99`. Since both files are in the same `cmd` package, do NOT define it again in app.go — just call it directly.

```go
// apps/cli/cmd/app.go
package cmd

import (
	"context"
	"fmt"
	"os"
	"strings"

	"github.com/olekukonko/tablewriter"
	"github.com/spf13/cobra"
	"github.com/srkn0/devhub-cli/internal/config"
	"github.com/srkn0/devhub-cli/internal/forward"
)

var appCmd = &cobra.Command{
	Use:   "app",
	Short: "Manage app instances in the active environment",
}

var appListCmd = &cobra.Command{
	Use:   "list",
	Short: "List app instances in the active environment",
	RunE: func(cmd *cobra.Command, args []string) error {
		client, err := loadClient()
		if err != nil {
			return err
		}

		var instances []struct {
			Name        string `json:"name"`
			TemplateRef string `json:"templateRef"`
			Phase       string `json:"phase"`
			Ready       bool   `json:"ready"`
			CreatedAt   string `json:"createdAt"`
		}
		if err := client.Query("appInstance.list", nil, &instances); err != nil {
			return err
		}

		table := tablewriter.NewWriter(os.Stdout)
		table.SetHeader([]string{"Name", "Template", "Phase", "Ready", "Created"})
		table.SetBorder(false)
		for _, i := range instances {
			ready := "No"
			if i.Ready {
				ready = "Yes"
			}
			table.Append([]string{i.Name, i.TemplateRef, i.Phase, ready, i.CreatedAt})
		}
		table.Render()
		return nil
	},
}

var appDeployCmd = &cobra.Command{
	Use:   "deploy <template-name>",
	Short: "Deploy an app from a template into the active environment",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		instanceName, _ := cmd.Flags().GetString("name")
		if instanceName == "" {
			return fmt.Errorf("--name is required")
		}
		storage, _ := cmd.Flags().GetString("storage")

		client, err := loadClient()
		if err != nil {
			return err
		}

		input := map[string]any{
			"templateRef": args[0],
			"name":        instanceName,
		}
		if storage != "" {
			input["storage"] = storage
		}

		var result struct {
			Name      string `json:"name"`
			Namespace string `json:"namespace"`
		}
		if err := client.Mutation("appInstance.create", input, &result); err != nil {
			return err
		}

		fmt.Printf("Deploying %q from template %q in namespace %s\n", result.Name, args[0], result.Namespace)
		return nil
	},
}

var appDestroyCmd = &cobra.Command{
	Use:   "destroy <name>",
	Short: "Delete an app instance from the active environment",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		client, err := loadClient()
		if err != nil {
			return err
		}

		var result struct{ Name string `json:"name"` }
		if err := client.Mutation("appInstance.delete", map[string]string{"name": args[0]}, &result); err != nil {
			return err
		}

		fmt.Printf("Deleted %q\n", args[0])
		return nil
	},
}

var appCredentialsCmd = &cobra.Command{
	Use:   "credentials <name>",
	Short: "Print connection credentials for an app instance",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		client, err := loadClient()
		if err != nil {
			return err
		}

		var creds map[string]string
		if err := client.Query("appInstance.getCredentials", map[string]string{"name": args[0]}, &creds); err != nil {
			return err
		}

		table := tablewriter.NewWriter(os.Stdout)
		table.SetHeader([]string{"Key", "Value"})
		table.SetBorder(false)
		for k, v := range creds {
			table.Append([]string{k, v})
		}
		table.Render()
		return nil
	},
}

var appForwardCmd = &cobra.Command{
	Use:   "forward <name>",
	Short: "Port-forward an app instance to localhost",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		localPort, _ := cmd.Flags().GetInt("local-port")
		remotePort, _ := cmd.Flags().GetInt("port")

		cfg, err := config.Load()
		if err != nil {
			return err
		}

		// Convert http(s):// base URL to ws(s)://
		wsBase := strings.Replace(cfg.ServerURL, "https://", "wss://", 1)
		wsBase = strings.Replace(wsBase, "http://", "ws://", 1)

		// API returns namespace via getCredentials; derive namespace via appInstance.list
		client, err := loadClient()
		if err != nil {
			return err
		}
		var instances []struct {
			Name      string `json:"name"`
			Namespace string `json:"namespace"`
			Phase     string `json:"phase"`
		}
		if err := client.Query("appInstance.list", nil, &instances); err != nil {
			return err
		}

		var namespace string
		for _, i := range instances {
			if i.Name == args[0] {
				namespace = i.Namespace
				break
			}
		}
		if namespace == "" {
			return fmt.Errorf("instance %q not found in active environment", args[0])
		}

		if localPort == 0 || remotePort == 0 {
			return fmt.Errorf("--local-port and --port are required")
		}

		wsURL := fmt.Sprintf("%s/portforward/%s/%s?port=%d", wsBase, namespace, args[0], remotePort)
		return forward.StartTunnel(context.Background(), localPort, wsURL, cfg.APIKey)
	},
}

func init() {
	appDeployCmd.Flags().StringP("name", "n", "", "Instance name (required)")
	appDeployCmd.Flags().String("storage", "", "Storage size override (e.g. 2Gi)")
	appForwardCmd.Flags().Int("local-port", 0, "Local port to listen on")
	appForwardCmd.Flags().Int("port", 0, "Remote port to forward")

	appCmd.AddCommand(appListCmd)
	appCmd.AddCommand(appDeployCmd)
	appCmd.AddCommand(appDestroyCmd)
	appCmd.AddCommand(appCredentialsCmd)
	appCmd.AddCommand(appForwardCmd)
}

func loadClient() (*apiclient.Client, error) {
	cfg, err := config.Load()
	if err != nil {
		return nil, err
	}
	return apiclient.New(cfg.ServerURL, cfg.APIKey), nil
}
```

Note: `loadClient()` is defined at `apps/cli/cmd/env.go:99`. It is accessible from `app.go` because both are in the same `cmd` package. Do not define it again.

- [ ] **Step 4: Verify it compiles**

```bash
cd apps/cli && go build ./...
```

Expected: no output (success). If `loadClient` is duplicated, move it to `cmd/helpers.go`:

```go
// apps/cli/cmd/helpers.go
package cmd

import (
	"github.com/srkn0/devhub-cli/internal/apiclient"
	"github.com/srkn0/devhub-cli/internal/config"
)

func loadClient() (*apiclient.Client, error) {
	cfg, err := config.Load()
	if err != nil {
		return nil, err
	}
	return apiclient.New(cfg.ServerURL, cfg.APIKey), nil
}
```

Then remove `loadClient` from `app.go` and any other file that defines it.

---

## Task 16: Register appCmd in root.go

**Files:**
- Modify: `apps/cli/cmd/root.go`

- [ ] **Step 1: Add appCmd to the root command**

In `apps/cli/cmd/root.go`, the `Execute()` function calls `rootCmd.AddCommand(authCmd, envCmd)`. Add `appCmd` to that same call:

```go
func Execute() {
	rootCmd.AddCommand(authCmd, envCmd, appCmd)
	if err := rootCmd.Execute(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
```

- [ ] **Step 2: Build and smoke test**

```bash
cd apps/cli && go build -o /tmp/devhub . && /tmp/devhub app --help
```

Expected:
```
Manage app instances in the active environment

Usage:
  devhub app [command]

Available Commands:
  credentials Print connection credentials for an app instance
  deploy      Deploy an app from a template into the active environment
  destroy     Delete an app instance from the active environment
  forward     Port-forward an app instance to localhost
  list        List app instances in the active environment
```

- [ ] **Step 3: Commit**

```bash
git add apps/cli/
git commit -m "feat(cli): add devhub app commands (list, deploy, destroy, credentials, forward)"
```

---

## Task 17: WebSocket Port-Forward Proxy (Server Side)

**Files:**
- Create: `apps/server/src/routes/portforward.ts`
- Modify: `apps/server/src/index.ts`

The server adds a raw Hono route (outside tRPC) that authenticates via `x-api-key`, looks up the pod for the named AppInstance, and proxies traffic bidirectionally between the WebSocket client and a K8s port-forward stream.

- [ ] **Step 1: Add ws dependency**

```bash
cd apps/server && pnpm add ws && pnpm add -D @types/ws
```

- [ ] **Step 2: Create the portforward route**

```typescript
// apps/server/src/routes/portforward.ts
import { auth } from "@devhub/auth";
import k8s from "@kubernetes/client-node";
import { IncomingMessage } from "http";
import { Duplex } from "stream";
import { WebSocket, WebSocketServer } from "ws";

const kc = new k8s.KubeConfig();
if (process.env.KUBERNETES_SERVICE_HOST) {
  kc.loadFromCluster();
} else {
  kc.loadFromDefault();
}

const portForwardApi = new k8s.PortForward(kc);
const coreV1 = kc.makeApiClient(k8s.CoreV1Api);

export const portforwardApp = new Hono();

// Returns the first running pod name for the given service selector in a namespace
async function resolvePod(namespace: string, instanceName: string): Promise<string> {
  const svc = await coreV1.readNamespacedService(instanceName, namespace);
  const selector = (svc.body as k8s.V1Service).spec?.selector;
  if (!selector) throw new Error(`Service ${instanceName} has no selector`);

  const labelSelector = Object.entries(selector)
    .map(([k, v]) => `${k}=${v}`)
    .join(",");

  const pods = await coreV1.listNamespacedPod(
    namespace,
    undefined, undefined, undefined, undefined,
    labelSelector,
  );
  const running = (pods.body as k8s.V1PodList).items?.find(
    (p) => p.status?.phase === "Running",
  );
  if (!running?.metadata?.name) {
    throw new Error(`No running pod found for ${instanceName}`);
  }
  return running.metadata.name;
}

// WebSocket upgrade handler — attached to the Node.js HTTP server directly
export function attachPortForwardWS(
  server: import("http").Server,
) {
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", async (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? "", `http://${req.headers.host}`);
    const match = url.pathname.match(/^\/portforward\/([^/]+)\/([^/]+)$/);
    if (!match) {
      socket.destroy();
      return;
    }

    const [, namespace, instanceName] = match;
    const port = parseInt(url.searchParams.get("port") ?? "0", 10);
    if (!port) {
      socket.destroy();
      return;
    }

    // Authenticate via x-api-key
    const apiKey = req.headers["x-api-key"] as string | undefined;
    if (!apiKey) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }

    try {
      const session = await auth.api.getSession({
        headers: new Headers({ "x-api-key": apiKey }),
      });
      if (!session?.user) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
    } catch {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, async (ws: WebSocket) => {
      try {
        const podName = await resolvePod(namespace!, instanceName!);

        // Bidirectional stream: pod stdout → ws client, ws client → pod stdin
        const wsStream = WebSocket.createWebSocketStream(ws, {
          objectMode: false,
        }) as Duplex;

        // portForward(namespace, pod, ports, stdout, stderr, stdin)
        await portForwardApi.portForward(
          namespace!,
          podName,
          [port],
          wsStream,
          null,
          wsStream,
        );
      } catch (err: any) {
        ws.close(1011, err.message ?? "Port-forward failed");
      }
    });
  });
}
```

- [ ] **Step 3: Wire into index.ts**

At the bottom of `apps/server/src/index.ts`, after the `serve(...)` call, add:

```typescript
import { attachPortForwardWS } from "./routes/portforward";

// serve() returns the Node.js http.Server
const server = serve(
  { fetch: app.fetch, port: Number(env.PORT ?? 3000) },
  (info) => {
    console.log(`Server running on port ${info.port}`);
  },
);

attachPortForwardWS(server);
```

Note: Replace the existing `serve(...)` call with the one above that captures its return value. The existing call is at the bottom of `index.ts` — update it so `server` holds the reference.

- [ ] **Step 4: Verify types**

```bash
cd apps/server && pnpm check-types
```

Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/routes/ apps/server/src/index.ts apps/server/package.json
git commit -m "feat(server): add WebSocket port-forward proxy endpoint"
```

---

## Task 18: Seed AppTemplates + End-to-End Verification

Smoke-test the full flow: create templates, deploy an instance, check status, fetch credentials.

- [ ] **Step 1: Apply sample AppTemplate CRs**

```bash
kubectl apply -f - <<'EOF'
apiVersion: devhub.srkn.me/v1alpha1
kind: AppTemplate
metadata:
  name: postgres-16
spec:
  displayName: "PostgreSQL 16"
  description: "Relational database"
  needsPassword: true
  source:
    builtin:
      preset: postgres
---
apiVersion: devhub.srkn.me/v1alpha1
kind: AppTemplate
metadata:
  name: redis-7
spec:
  displayName: "Redis 7"
  description: "In-memory cache"
  needsPassword: false
  source:
    builtin:
      preset: redis
EOF
```

- [ ] **Step 2: Verify templates show as Available**

```bash
kubectl get apptemplates
```

Expected:
```
NAME          DISPLAY          PRESET    AGE
postgres-16   PostgreSQL 16    postgres  5s
redis-7       Redis 7          redis     5s
```

- [ ] **Step 3: Verify templates appear in the web UI**

Open `https://aporoute.de/templates` (as admin). The two templates should appear as cards.

- [ ] **Step 4: Deploy an AppInstance via CLI**

```bash
# Ensure you are logged in and have an active environment
/tmp/devhub app list
/tmp/devhub app deploy postgres-16 --name my-db
```

Expected: `Deploying "my-db" from template "postgres-16" in namespace devhub-<your-env>`.

- [ ] **Step 5: Watch the AppInstance reconcile**

```bash
kubectl get appinstances -n devhub-<your-env> -w
```

Expected: phase transitions `Provisioning` → `Ready`.

- [ ] **Step 6: Fetch credentials**

```bash
/tmp/devhub app credentials my-db
```

Expected: table with `POSTGRES_USER`, `POSTGRES_PASSWORD`, `DATABASE_URL`, etc.

- [ ] **Step 7: Verify dashboard in web UI**

Open `https://aporoute.de/dashboard`. The `my-db` instance should appear with phase `Ready`. Clicking "Credentials" should show the connection details.

- [ ] **Step 8: Deploy via web UI**

Open `https://aporoute.de/instances/new`, pick `redis-7`, name it `my-cache`, click Deploy. Verify redirect to `/dashboard` and `my-cache` appears.

- [ ] **Step 9: Delete AppInstance and verify cascade**

```bash
/tmp/devhub app destroy my-db
kubectl get deploy,svc,pvc,secret -n devhub-<your-env> | grep my-db
```

Expected: no resources found (cascade delete via owner references).

- [ ] **Step 10: Final commit**

```bash
git add .
git commit -m "chore: end-to-end verification of Slice 2 (AppTemplate + AppInstance)"
```
