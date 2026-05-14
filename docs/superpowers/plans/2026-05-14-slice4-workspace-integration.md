# Slice 4 — Workspace Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Wire the existing `Workspace` CRD into the full stack — refactoring the operator controller (adding PVC + Service + status phase), adding a tRPC `workspace` router, a `/workspaces` web page, and `devhub workspace` CLI commands.

**Architecture:** The Workspace controller is refactored to match AppInstanceReconciler patterns: finalizer, PVC (20Gi) for persistent code-server config, ClusterIP Service on port 8443, and phase/ready status tracking. The API router follows the same `getActiveNamespace` pattern as `app-instances.ts`, scoping all operations to the caller's active environment. SSH private keys are stored as K8s Secrets in the env namespace, created and deleted by the API alongside the Workspace CR.

**Tech Stack:** Go (controller-runtime, Kubebuilder), TypeScript (tRPC, Zod), Next.js (React, TanStack Query), Cobra CLI

---

## File Map

| File | Action | Responsibility |
|------|--------|---------------|
| `apps/operator/api/v1alpha1/workspace_types.go` | Modify | Remove Branch from RepositorySpec; add Phase/Ready to WorkspaceStatus |
| `apps/operator/api/v1alpha1/zz_generated.deepcopy.go` | Regenerate | Auto-generated via `make generate` |
| `apps/operator/config/crd/bases/devhub.srkn.me_workspaces.yaml` | Regenerate | Auto-generated via `make manifests` |
| `apps/operator/internal/controller/workspace_controller.go` | Rewrite | Reconcile loop: finalizer, PVC, Deployment, Service, readiness |
| `apps/operator/internal/controller/workspace_helpers.go` | Modify | `labelsForWorkspace(name string)` — remove doFinalizer helper |
| `apps/operator/internal/controller/workspace_deployment.go` | Modify | PVC volume mount (replaces EmptyDir), simplified repo URLs |
| `packages/api/src/k8s-constants.ts` | Modify | Add WORKSPACE_* constants |
| `packages/api/src/routers/workspaces.ts` | Create | list / create / delete / getForwardInfo procedures |
| `packages/api/src/routers/index.ts` | Modify | Register workspace router |
| `apps/web/src/app/workspaces/page.tsx` | Create | Server component with auth redirect |
| `apps/web/src/app/workspaces/workspaces-client.tsx` | Create | List table, create modal, delete modal |
| `apps/web/src/components/header.tsx` | Modify | Add Workspaces nav link |
| `apps/cli/cmd/workspace.go` | Create | list / create / delete / forward commands |
| `apps/cli/cmd/root.go` | Modify | Register workspaceCmd |

---

### Task 1: Operator — CRD type changes + regeneration

**Files:**
- Modify: `apps/operator/api/v1alpha1/workspace_types.go`
- Regenerate: `apps/operator/api/v1alpha1/zz_generated.deepcopy.go`
- Regenerate: `apps/operator/config/crd/bases/devhub.srkn.me_workspaces.yaml`

- [ ] **Step 1: Update workspace_types.go**

Replace the file content at `apps/operator/api/v1alpha1/workspace_types.go`:

```go
package v1alpha1

import (
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// WorkspaceSpec defines the desired state of Workspace.
type WorkspaceSpec struct {
	Repositories    []RepositorySpec             `json:"repositories,omitempty"`
	Resources       Resources                    `json:"resources,omitempty"`
	SSHKeySecretRef *corev1.LocalObjectReference `json:"sshKeySecretRef,omitempty"`
}

// RepositorySpec is a git repository to clone into the workspace on startup.
type RepositorySpec struct {
	URL string `json:"url"`
}

// Resources defines optional CPU/memory constraints for the workspace pod.
type Resources struct {
	CPU    string `json:"cpu,omitempty"`
	Memory string `json:"memory,omitempty"`
}

// WorkspaceStatus defines the observed state of Workspace.
type WorkspaceStatus struct {
	Phase      string             `json:"phase,omitempty"`
	Ready      bool               `json:"ready,omitempty"`
	Conditions []metav1.Condition `json:"conditions,omitempty" patchStrategy:"merge" patchMergeKey:"type" protobuf:"bytes,1,rep,name=conditions"`
}

// +kubebuilder:object:root=true
// +kubebuilder:subresource:status
// +kubebuilder:printcolumn:name="Phase",type="string",JSONPath=".status.phase"
// +kubebuilder:printcolumn:name="Ready",type="boolean",JSONPath=".status.ready"

// Workspace is the Schema for the workspaces API.
type Workspace struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`

	Spec   WorkspaceSpec   `json:"spec,omitempty"`
	Status WorkspaceStatus `json:"status,omitempty"`
}

// +kubebuilder:object:root=true

// WorkspaceList contains a list of Workspace.
type WorkspaceList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`
	Items           []Workspace `json:"items"`
}

func init() {
	SchemeBuilder.Register(&Workspace{}, &WorkspaceList{})
}
```

- [ ] **Step 2: Regenerate deepcopy and CRD manifest**

```bash
cd apps/operator
make generate
make manifests
```

Expected: exits 0, updates `zz_generated.deepcopy.go` and `config/crd/bases/devhub.srkn.me_workspaces.yaml`.

- [ ] **Step 3: Verify build**

```bash
cd apps/operator && go build ./...
```

Expected: no output, exit 0.

- [ ] **Step 4: Apply CRD to cluster**

```bash
kubectl apply -f apps/operator/config/crd/bases/devhub.srkn.me_workspaces.yaml
```

Expected: `customresourcedefinition.apiextensions.k8s.io/workspaces.devhub.srkn.me configured`

- [ ] **Step 5: Commit**

```bash
git add apps/operator/api/v1alpha1/workspace_types.go \
        apps/operator/api/v1alpha1/zz_generated.deepcopy.go \
        apps/operator/config/crd/bases/devhub.srkn.me_workspaces.yaml
git commit -m "feat(operator): add phase/ready to WorkspaceStatus, remove Branch from RepositorySpec"
```

---

### Task 2: Workspace controller refactor

**Files:**
- Modify: `apps/operator/internal/controller/workspace_helpers.go`
- Modify: `apps/operator/internal/controller/workspace_deployment.go`
- Rewrite: `apps/operator/internal/controller/workspace_controller.go`

- [ ] **Step 1: Update workspace_helpers.go**

Replace `apps/operator/internal/controller/workspace_helpers.go` with:

```go
package controller

func labelsForWorkspace(name string) map[string]string {
	return map[string]string{
		"app.kubernetes.io/name":       "workspace",
		"app.kubernetes.io/instance":   name,
		"app.kubernetes.io/managed-by": "WorkspaceController",
	}
}
```

- [ ] **Step 2: Update workspace_deployment.go**

Replace `apps/operator/internal/controller/workspace_deployment.go` with:

```go
package controller

import (
	"strings"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/utils/ptr"
)

func (r *WorkspaceReconciler) deploymentForWorkspace(workspace *devhubv1alpha1.Workspace) (*appsv1.Deployment, error) {
	ls := labelsForWorkspace(workspace.Name)

	containers := []corev1.Container{{
		Image: "linuxserver/code-server",
		Name:  "workspace",
		Env: []corev1.EnvVar{
			{Name: "PUID", Value: "1000"},
			{Name: "PGID", Value: "1000"},
			{Name: "TZ", Value: "Europe/Berlin"},
		},
		ImagePullPolicy: corev1.PullIfNotPresent,
		Ports: []corev1.ContainerPort{{
			ContainerPort: 8443,
			Name:          "workspace",
		}},
		VolumeMounts: []corev1.VolumeMount{
			{Name: "config", MountPath: "/config"},
		},
	}}

	volumes := []corev1.Volume{{
		Name: "config",
		VolumeSource: corev1.VolumeSource{
			PersistentVolumeClaim: &corev1.PersistentVolumeClaimVolumeSource{
				ClaimName: workspace.Name + "-config",
			},
		},
	}}

	var initContainers []corev1.Container

	if len(workspace.Spec.Repositories) > 0 {
		urls := make([]string, 0, len(workspace.Spec.Repositories))
		for _, repo := range workspace.Spec.Repositories {
			urls = append(urls, repo.URL)
		}
		repoList := strings.Join(urls, ",")

		if workspace.Spec.SSHKeySecretRef != nil {
			volumes = append(volumes, corev1.Volume{
				Name: "ssh-key",
				VolumeSource: corev1.VolumeSource{
					Secret: &corev1.SecretVolumeSource{
						SecretName:  workspace.Spec.SSHKeySecretRef.Name,
						DefaultMode: ptr.To(int32(0600)),
					},
				},
			})
			initContainers = append(initContainers, corev1.Container{
				Image: "alpine/git",
				Name:  "git-init",
				Command: []string{"sh", "-c", `
set -e
mkdir -p /config/.ssh /config/workspace

if [ -z "$(ls /ssh-key/ 2>/dev/null)" ]; then
  echo "ERROR: No SSH key found in /ssh-key/"
  exit 1
fi

cp /ssh-key/* /config/.ssh/id_ed25519
chmod 600 /config/.ssh/id_ed25519
echo "SSH key loaded"

echo "$GIT_REPOS" | tr ',' '\n' | while read -r GIT_REPO; do
  GIT_REPO=$(echo "$GIT_REPO" | tr -d '[:space:]')
  [ -z "$GIT_REPO" ] && continue
  GIT_HOST=$(echo "$GIT_REPO" | sed 's/git@//;s/:.*//')
  if ! grep -q "$GIT_HOST" /config/.ssh/known_hosts 2>/dev/null; then
    for i in 1 2 3; do
      ssh-keyscan -t ed25519,ecdsa,rsa "$GIT_HOST" >> /config/.ssh/known_hosts 2>/dev/null && break
      sleep 2
    done
  fi
  chmod 600 /config/.ssh/known_hosts
  REPO_NAME=$(basename "$GIT_REPO" .git)
  SSH_CMD="ssh -i /config/.ssh/id_ed25519 -o UserKnownHostsFile=/config/.ssh/known_hosts -o StrictHostKeyChecking=yes"
  if [ ! -d /config/workspace/$REPO_NAME/.git ]; then
    GIT_SSH_COMMAND="$SSH_CMD" git clone "$GIT_REPO" /config/workspace/$REPO_NAME
  fi
done
chown -R 1000:1000 /config/.ssh /config/workspace
`},
				Env: []corev1.EnvVar{{Name: "GIT_REPOS", Value: repoList}},
				VolumeMounts: []corev1.VolumeMount{
					{Name: "ssh-key", MountPath: "/ssh-key", ReadOnly: true},
					{Name: "config", MountPath: "/config"},
				},
			})
		} else {
			initContainers = append(initContainers, corev1.Container{
				Image: "alpine/git",
				Name:  "git-init",
				Command: []string{"sh", "-c", `
set -e
mkdir -p /config/workspace

echo "$GIT_REPOS" | tr ',' '\n' | while read -r GIT_REPO; do
  GIT_REPO=$(echo "$GIT_REPO" | tr -d '[:space:]')
  [ -z "$GIT_REPO" ] && continue
  REPO_NAME=$(basename "$GIT_REPO" .git)
  if [ ! -d /config/workspace/$REPO_NAME/.git ]; then
    git clone "$GIT_REPO" /config/workspace/$REPO_NAME
  fi
done
chown -R 1000:1000 /config/workspace
`},
				Env: []corev1.EnvVar{{Name: "GIT_REPOS", Value: repoList}},
				VolumeMounts: []corev1.VolumeMount{
					{Name: "config", MountPath: "/config"},
				},
			})
		}
	}

	dep := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{
			Name:      workspace.Name,
			Namespace: workspace.Namespace,
		},
		Spec: appsv1.DeploymentSpec{
			Replicas: ptr.To[int32](1),
			Selector: &metav1.LabelSelector{MatchLabels: ls},
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{Labels: ls},
				Spec: corev1.PodSpec{
					InitContainers: initContainers,
					Containers:     containers,
					Volumes:        volumes,
				},
			},
		},
	}

	return dep, nil
}
```

- [ ] **Step 3: Rewrite workspace_controller.go**

Replace `apps/operator/internal/controller/workspace_controller.go` with:

```go
package controller

import (
	"context"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	logf "sigs.k8s.io/controller-runtime/pkg/log"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
)

const (
	workspaceFinalizer     = "workspace.srkn.me/finalizer"
	typeAvailableWorkspace = "Available"
)

// WorkspaceReconciler reconciles a Workspace object.
type WorkspaceReconciler struct {
	client.Client
	Scheme   *runtime.Scheme
	Recorder record.EventRecorder
}

// +kubebuilder:rbac:groups=devhub.srkn.me,resources=workspaces,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=workspaces/status,verbs=get;update;patch
// +kubebuilder:rbac:groups=devhub.srkn.me,resources=workspaces/finalizers,verbs=update
// +kubebuilder:rbac:groups=apps,resources=deployments,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=services,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=persistentvolumeclaims,verbs=get;list;watch;create;update;patch;delete
// +kubebuilder:rbac:groups=core,resources=secrets,verbs=get;list;watch
// +kubebuilder:rbac:groups=core,resources=pods,verbs=get;list;watch
// +kubebuilder:rbac:groups=core,resources=events,verbs=create;patch

func (r *WorkspaceReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	log := logf.FromContext(ctx)

	workspace := &devhubv1alpha1.Workspace{}
	if err := r.Get(ctx, req.NamespacedName, workspace); err != nil {
		if apierrors.IsNotFound(err) {
			return ctrl.Result{}, nil
		}
		return ctrl.Result{}, err
	}

	log.Info("Reconciling Workspace", "name", workspace.Name, "namespace", workspace.Namespace, "phase", workspace.Status.Phase)

	// Init status on first observation
	if len(workspace.Status.Conditions) == 0 {
		meta.SetStatusCondition(&workspace.Status.Conditions, metav1.Condition{
			Type:    typeAvailableWorkspace,
			Status:  metav1.ConditionUnknown,
			Reason:  "Reconciling",
			Message: "Starting reconciliation",
		})
		workspace.Status.Phase = "Provisioning"
		return ctrl.Result{}, r.Status().Update(ctx, workspace)
	}

	// Handle deletion — cascade deletes owned Deployment, Service, PVC
	if workspace.GetDeletionTimestamp() != nil {
		if controllerutil.ContainsFinalizer(workspace, workspaceFinalizer) {
			log.Info("Removing finalizer for Workspace", "name", workspace.Name)
			controllerutil.RemoveFinalizer(workspace, workspaceFinalizer)
			return ctrl.Result{}, r.Update(ctx, workspace)
		}
		return ctrl.Result{}, nil
	}

	// Add finalizer
	if !controllerutil.ContainsFinalizer(workspace, workspaceFinalizer) {
		log.Info("Adding finalizer", "name", workspace.Name)
		controllerutil.AddFinalizer(workspace, workspaceFinalizer)
		if err := r.Update(ctx, workspace); err != nil {
			return ctrl.Result{}, err
		}
	}

	// Ensure PVC
	pvc := &corev1.PersistentVolumeClaim{}
	pvcName := workspace.Name + "-config"
	if err := r.Get(ctx, types.NamespacedName{Name: pvcName, Namespace: workspace.Namespace}, pvc); err != nil {
		if !apierrors.IsNotFound(err) {
			return ctrl.Result{}, err
		}
		log.Info("Creating PVC", "name", pvcName)
		newPVC := &corev1.PersistentVolumeClaim{
			ObjectMeta: metav1.ObjectMeta{Name: pvcName, Namespace: workspace.Namespace},
			Spec: corev1.PersistentVolumeClaimSpec{
				AccessModes: []corev1.PersistentVolumeAccessMode{corev1.ReadWriteOnce},
				Resources: corev1.VolumeResourceRequirements{
					Requests: corev1.ResourceList{
						corev1.ResourceStorage: resource.MustParse("20Gi"),
					},
				},
			},
		}
		if err := ctrl.SetControllerReference(workspace, newPVC, r.Scheme); err != nil {
			return ctrl.Result{}, err
		}
		if err := r.Create(ctx, newPVC); err != nil && !apierrors.IsAlreadyExists(err) {
			return ctrl.Result{}, err
		}
	}

	// Ensure Deployment
	deploy := &appsv1.Deployment{}
	if err := r.Get(ctx, types.NamespacedName{Name: workspace.Name, Namespace: workspace.Namespace}, deploy); err != nil {
		if !apierrors.IsNotFound(err) {
			return ctrl.Result{}, err
		}
		log.Info("Creating Deployment", "name", workspace.Name)
		dep, err := r.deploymentForWorkspace(workspace)
		if err != nil {
			return ctrl.Result{}, err
		}
		if err := ctrl.SetControllerReference(workspace, dep, r.Scheme); err != nil {
			return ctrl.Result{}, err
		}
		if err := r.Create(ctx, dep); err != nil && !apierrors.IsAlreadyExists(err) {
			return ctrl.Result{}, err
		}
	}

	// Ensure Service
	svc := &corev1.Service{}
	if err := r.Get(ctx, types.NamespacedName{Name: workspace.Name, Namespace: workspace.Namespace}, svc); err != nil {
		if !apierrors.IsNotFound(err) {
			return ctrl.Result{}, err
		}
		log.Info("Creating Service", "name", workspace.Name)
		newSvc := &corev1.Service{
			ObjectMeta: metav1.ObjectMeta{Name: workspace.Name, Namespace: workspace.Namespace},
			Spec: corev1.ServiceSpec{
				Selector: labelsForWorkspace(workspace.Name),
				Ports: []corev1.ServicePort{{
					Name: "workspace",
					Port: 8443,
				}},
			},
		}
		if err := ctrl.SetControllerReference(workspace, newSvc, r.Scheme); err != nil {
			return ctrl.Result{}, err
		}
		if err := r.Create(ctx, newSvc); err != nil && !apierrors.IsAlreadyExists(err) {
			return ctrl.Result{}, err
		}
	}

	// Check readiness
	current := &appsv1.Deployment{}
	if err := r.Get(ctx, types.NamespacedName{Name: workspace.Name, Namespace: workspace.Namespace}, current); err == nil {
		ready := current.Status.ReadyReplicas > 0
		if ready && workspace.Status.Phase != "Ready" {
			log.Info("Workspace is Ready", "name", workspace.Name)
			workspace.Status.Phase = "Ready"
			workspace.Status.Ready = true
			meta.SetStatusCondition(&workspace.Status.Conditions, metav1.Condition{
				Type:    typeAvailableWorkspace,
				Status:  metav1.ConditionTrue,
				Reason:  "DeploymentReady",
				Message: "Workspace deployment is ready",
			})
		} else if !ready && workspace.Status.Phase == "Ready" {
			workspace.Status.Phase = "Provisioning"
			workspace.Status.Ready = false
		}
		if err := r.Status().Update(ctx, workspace); err != nil {
			return ctrl.Result{}, err
		}
	}

	return ctrl.Result{RequeueAfter: 10_000_000_000}, nil
}

// SetupWithManager sets up the controller with the Manager.
func (r *WorkspaceReconciler) SetupWithManager(mgr ctrl.Manager) error {
	return ctrl.NewControllerManagedBy(mgr).
		For(&devhubv1alpha1.Workspace{}).
		Owns(&appsv1.Deployment{}).
		Owns(&corev1.Service{}).
		Owns(&corev1.PersistentVolumeClaim{}).
		Complete(r)
}
```

- [ ] **Step 4: Verify build**

```bash
cd apps/operator && go build ./...
```

Expected: no output, exit 0.

- [ ] **Step 5: Commit**

```bash
git add apps/operator/internal/controller/workspace_controller.go \
        apps/operator/internal/controller/workspace_helpers.go \
        apps/operator/internal/controller/workspace_deployment.go
git commit -m "feat(operator): refactor workspace controller — PVC, Service, status phase"
```

---

### Task 3: API — workspaces router

**Files:**
- Modify: `packages/api/src/k8s-constants.ts`
- Create: `packages/api/src/routers/workspaces.ts`
- Modify: `packages/api/src/routers/index.ts`

- [ ] **Step 1: Add workspace constants to k8s-constants.ts**

Append to `packages/api/src/k8s-constants.ts`:

```typescript
export const WORKSPACE_GROUP = "devhub.srkn.me";
export const WORKSPACE_VERSION = "v1alpha1";
export const WORKSPACE_PLURAL = "workspaces";
```

- [ ] **Step 2: Create workspaces.ts router**

Create `packages/api/src/routers/workspaces.ts`:

```typescript
import prisma from "@devhub/db";
import { TRPCError } from "@trpc/server";
import z from "zod";

import type { RequestHeaders } from "../context";
import { protectedProcedure, router } from "../index";
import { WORKSPACE_GROUP, WORKSPACE_PLURAL, WORKSPACE_VERSION } from "../k8s-constants";

interface WorkspaceObject {
  metadata: { name: string; namespace: string; creationTimestamp: string };
  spec: {
    repositories?: Array<{ url: string }>;
    sshKeySecretRef?: { name: string };
  };
  status?: { phase?: string; ready?: boolean };
}

interface WorkspaceList {
  items: WorkspaceObject[];
}

async function getActiveNamespace(
  activeOrganizationId: string | null | undefined,
  requestHeaders?: RequestHeaders,
): Promise<string> {
  const orgId = activeOrganizationId ?? requestHeaders?.get("x-organization-id") ?? null;
  if (!orgId) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "No active environment. Switch to an environment first.",
    });
  }
  const env = await prisma.environment.findUnique({ where: { orgId } });
  if (!env) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Active environment not found in database" });
  }
  return `devhub-${env.envName}`;
}

export const workspacesRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    const namespace = await getActiveNamespace(
      (ctx.session.session as any).activeOrganizationId,
      ctx.requestHeaders,
    );
    try {
      const { body } = await ctx.k8sCustomObjects.listNamespacedCustomObject(
        WORKSPACE_GROUP,
        WORKSPACE_VERSION,
        namespace,
        WORKSPACE_PLURAL,
      );
      const list = body as unknown as WorkspaceList;
      return list.items.map((w) => ({
        name: w.metadata.name,
        repos: w.spec.repositories?.map((r) => r.url) ?? [],
        phase: w.status?.phase ?? "Unknown",
        ready: w.status?.ready ?? false,
        createdAt: w.metadata.creationTimestamp,
      }));
    } catch (err) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Failed to list Workspaces",
        cause: err,
      });
    }
  }),

  create: protectedProcedure
    .input(
      z.object({
        name: z.string().regex(/^[a-z0-9-]+$/, "lowercase alphanumeric and hyphens only"),
        repos: z.array(z.string()).default([]),
        sshKey: z.string().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const namespace = await getActiveNamespace(
        (ctx.session.session as any).activeOrganizationId,
        ctx.requestHeaders,
      );

      if (input.sshKey) {
        const secretBody = {
          apiVersion: "v1",
          kind: "Secret",
          metadata: { name: `${input.name}-ssh-key`, namespace },
          type: "Opaque",
          data: { id_ed25519: Buffer.from(input.sshKey).toString("base64") },
        };
        try {
          await ctx.k8sCoreV1.createNamespacedSecret(namespace, secretBody as any);
        } catch (err: any) {
          if (err?.body?.reason === "AlreadyExists") {
            throw new TRPCError({
              code: "CONFLICT",
              message: `SSH key secret for "${input.name}" already exists`,
            });
          }
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Failed to create SSH key secret",
            cause: err,
          });
        }
      }

      const body = {
        apiVersion: `${WORKSPACE_GROUP}/${WORKSPACE_VERSION}`,
        kind: "Workspace",
        metadata: { name: input.name, namespace },
        spec: {
          repositories: input.repos.map((url) => ({ url })),
          ...(input.sshKey ? { sshKeySecretRef: { name: `${input.name}-ssh-key` } } : {}),
        },
      };

      try {
        await ctx.k8sCustomObjects.createNamespacedCustomObject(
          WORKSPACE_GROUP,
          WORKSPACE_VERSION,
          namespace,
          WORKSPACE_PLURAL,
          body,
        );
        return { name: input.name, namespace };
      } catch (err: any) {
        if (input.sshKey) {
          try {
            await ctx.k8sCoreV1.deleteNamespacedSecret(`${input.name}-ssh-key`, namespace);
          } catch {}
        }
        if (err?.body?.reason === "AlreadyExists") {
          throw new TRPCError({
            code: "CONFLICT",
            message: `Workspace "${input.name}" already exists`,
          });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to create Workspace",
          cause: err,
        });
      }
    }),

  delete: protectedProcedure
    .input(z.object({ name: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const namespace = await getActiveNamespace(
        (ctx.session.session as any).activeOrganizationId,
        ctx.requestHeaders,
      );
      try {
        await ctx.k8sCustomObjects.deleteNamespacedCustomObject(
          WORKSPACE_GROUP,
          WORKSPACE_VERSION,
          namespace,
          WORKSPACE_PLURAL,
          input.name,
        );
      } catch (err: any) {
        if (err?.body?.reason === "NotFound") {
          throw new TRPCError({ code: "NOT_FOUND", message: "Workspace not found" });
        }
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to delete Workspace",
          cause: err,
        });
      }
      try {
        await ctx.k8sCoreV1.deleteNamespacedSecret(`${input.name}-ssh-key`, namespace);
      } catch {}
      return { name: input.name };
    }),

  getForwardInfo: protectedProcedure
    .input(z.object({ name: z.string() }))
    .query(async ({ ctx, input }) => {
      const namespace = await getActiveNamespace(
        (ctx.session.session as any).activeOrganizationId,
        ctx.requestHeaders,
      );
      try {
        const { body } = await ctx.k8sCoreV1.listNamespacedPod(
          namespace,
          undefined,
          undefined,
          undefined,
          undefined,
          `app.kubernetes.io/instance=${input.name}`,
        );
        const pods = (body as any).items as any[];
        const pod = pods?.find((p: any) => p.status?.phase === "Running");
        if (!pod) {
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "No running pod found for this workspace",
          });
        }
        return { namespace, podName: pod.metadata.name as string, port: 8443 };
      } catch (err) {
        if (err instanceof TRPCError) throw err;
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to get forward info",
          cause: err,
        });
      }
    }),
});
```

- [ ] **Step 3: Register workspace router in index.ts**

Edit `packages/api/src/routers/index.ts` — add the import and register the router:

```typescript
import { protectedProcedure, publicProcedure, router } from "../index";
import { appInstancesRouter } from "./app-instances";
import { appTemplatesRouter } from "./app-templates";
import { environmentsRouter } from "./environments";
import { todoRouter } from "./todo";
import { workspacesRouter } from "./workspaces";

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
  workspace: workspacesRouter,
});
export type AppRouter = typeof appRouter;
```

- [ ] **Step 4: TypeScript check**

```bash
cd /path/to/repo && npx tsc --noEmit -p packages/api/tsconfig.json
```

Expected: no output, exit 0.

- [ ] **Step 5: Commit**

```bash
git add packages/api/src/k8s-constants.ts \
        packages/api/src/routers/workspaces.ts \
        packages/api/src/routers/index.ts
git commit -m "feat(api): add workspaces router (list, create, delete, getForwardInfo)"
```

---

### Task 4: Web — workspaces page + nav link

**Files:**
- Create: `apps/web/src/app/workspaces/page.tsx`
- Create: `apps/web/src/app/workspaces/workspaces-client.tsx`
- Modify: `apps/web/src/components/header.tsx`

- [ ] **Step 1: Create workspaces/page.tsx**

Create `apps/web/src/app/workspaces/page.tsx`:

```typescript
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";
import WorkspacesClient from "./workspaces-client";

export default async function WorkspacesPage() {
  const session = await authClient.getSession({
    fetchOptions: { headers: await headers(), throw: true },
  });
  if (!session?.user) redirect("/login");

  return (
    <div className="p-6">
      <h1 className="mb-4 text-2xl font-bold">Workspaces</h1>
      <WorkspacesClient />
    </div>
  );
}
```

- [ ] **Step 2: Create workspaces-client.tsx**

Create `apps/web/src/app/workspaces/workspaces-client.tsx`:

```typescript
"use client";

import { Button } from "@devhub/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@devhub/ui/components/card";
import { Input } from "@devhub/ui/components/input";
import { Label } from "@devhub/ui/components/label";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Loader2, Plus, Trash2, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { trpc } from "@/utils/trpc";

export default function WorkspacesClient() {
  const [showModal, setShowModal] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [repos, setRepos] = useState<string[]>([""]);
  const [sshKey, setSshKey] = useState("");

  const workspaces = useQuery(trpc.workspace.list.queryOptions());

  const createMutation = useMutation(
    trpc.workspace.create.mutationOptions({
      onSuccess: () => {
        workspaces.refetch();
        setShowModal(false);
        resetForm();
        toast.success("Workspace created");
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const deleteMutation = useMutation(
    trpc.workspace.delete.mutationOptions({
      onSuccess: (_, vars) => {
        workspaces.refetch();
        setConfirmDelete(null);
        toast.success(`Workspace "${vars.name}" deleted`);
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  function resetForm() {
    setName("");
    setRepos([""]);
    setSshKey("");
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const filteredRepos = repos.filter((r) => r.trim() !== "");
    createMutation.mutate({ name, repos: filteredRepos, sshKey: sshKey.trim() || undefined });
  }

  return (
    <>
      <div className="mb-4 flex justify-end">
        <Button onClick={() => setShowModal(true)}>
          <Plus className="mr-2 h-4 w-4" /> New Workspace
        </Button>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <Card className="w-full max-w-lg">
            <CardHeader>
              <CardTitle>Create Workspace</CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <Label htmlFor="ws-name">Name</Label>
                  <Input
                    id="ws-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="my-workspace"
                    pattern="[a-z0-9][a-z0-9-]*"
                    required
                  />
                </div>

                <div>
                  <Label>Repositories <span className="text-xs text-muted-foreground">(optional)</span></Label>
                  <div className="space-y-2">
                    {repos.map((url, i) => (
                      <div key={i} className="flex gap-2">
                        <Input
                          value={url}
                          onChange={(e) => {
                            const next = [...repos];
                            next[i] = e.target.value;
                            setRepos(next);
                          }}
                          placeholder="git@github.com:org/repo.git"
                          className="flex-1"
                        />
                        {repos.length > 1 && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={() => setRepos(repos.filter((_, j) => j !== i))}
                          >
                            <X className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    ))}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setRepos([...repos, ""])}
                    >
                      Add repo
                    </Button>
                  </div>
                </div>

                <div>
                  <Label htmlFor="ws-ssh-key">
                    SSH Private Key{" "}
                    <span className="text-xs text-muted-foreground">
                      (optional — required for private repos)
                    </span>
                  </Label>
                  <textarea
                    id="ws-ssh-key"
                    value={sshKey}
                    onChange={(e) => setSshKey(e.target.value)}
                    placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                    className="mt-1 w-full rounded-md border bg-transparent px-3 py-2 font-mono text-xs placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                    rows={4}
                  />
                </div>

                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => { setShowModal(false); resetForm(); }}
                  >
                    Cancel
                  </Button>
                  <Button type="submit" disabled={createMutation.isPending}>
                    {createMutation.isPending ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      "Create"
                    )}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>
        </div>
      )}

      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <Card className="w-full max-w-sm">
            <CardHeader>
              <CardTitle>Delete Workspace</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="mb-4 text-sm">
                Delete <strong>{confirmDelete}</strong>? This will permanently destroy the workspace,
                including all data in the 20Gi volume.
              </p>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setConfirmDelete(null)}>
                  Cancel
                </Button>
                <Button
                  variant="destructive"
                  disabled={deleteMutation.isPending}
                  onClick={() => deleteMutation.mutate({ name: confirmDelete })}
                >
                  {deleteMutation.isPending ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    "Delete"
                  )}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {workspaces.isLoading ? (
        <div className="flex justify-center py-8">
          <Loader2 className="h-8 w-8 animate-spin" />
        </div>
      ) : workspaces.data?.length === 0 ? (
        <p className="py-8 text-center text-muted-foreground">
          No workspaces yet.{" "}
          <button className="underline underline-offset-2" onClick={() => setShowModal(true)}>
            Create your first one.
          </button>
        </p>
      ) : (
        <div className="rounded border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                <th className="px-4 py-2 text-left font-medium">Name</th>
                <th className="px-4 py-2 text-left font-medium">Repos</th>
                <th className="px-4 py-2 text-left font-medium">Phase</th>
                <th className="px-4 py-2 text-left font-medium">Created</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {workspaces.data?.map((ws) => (
                <tr key={ws.name} className="border-b hover:bg-muted/30">
                  <td className="px-4 py-2 font-mono">{ws.name}</td>
                  <td className="px-4 py-2 text-xs text-muted-foreground">
                    {ws.repos.length > 0 ? ws.repos.join(", ") : "—"}
                  </td>
                  <td className="px-4 py-2">
                    <span
                      className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${
                        ws.phase === "Ready"
                          ? "bg-green-100 text-green-800"
                          : ws.phase === "Provisioning"
                            ? "bg-yellow-100 text-yellow-800"
                            : ws.phase === "Failed"
                              ? "bg-red-100 text-red-800"
                              : "bg-gray-100 text-gray-800"
                      }`}
                    >
                      {ws.phase}
                    </span>
                  </td>
                  <td className="px-4 py-2">{new Date(ws.createdAt).toLocaleDateString()}</td>
                  <td className="px-4 py-2 text-right">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      onClick={() => setConfirmDelete(ws.name)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
```

- [ ] **Step 3: Add Workspaces nav link in header.tsx**

In `apps/web/src/components/header.tsx`, update the `links` array inside the `Header` component. The current array is:

```typescript
  const links = [
    { to: "/", label: "Home" },
    { to: "/dashboard", label: "Dashboard" },
    ...(session?.user ? [{ to: "/environments", label: "Environments" }] : []),
    ...(isAdmin ? [{ to: "/templates", label: "Templates" }] : []),
  ];
```

Replace it with:

```typescript
  const links = [
    { to: "/", label: "Home" },
    { to: "/dashboard", label: "Dashboard" },
    ...(session?.user ? [{ to: "/environments", label: "Environments" }] : []),
    ...(session?.user ? [{ to: "/workspaces", label: "Workspaces" }] : []),
    ...(isAdmin ? [{ to: "/templates", label: "Templates" }] : []),
  ];
```

- [ ] **Step 4: TypeScript check**

```bash
cd apps/web && npx tsc --noEmit
```

Expected: no output, exit 0.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/app/workspaces/ apps/web/src/components/header.tsx
git commit -m "feat(web): add /workspaces page with create/delete UI and nav link"
```

---

### Task 5: CLI — workspace commands

**Files:**
- Create: `apps/cli/cmd/workspace.go`
- Modify: `apps/cli/cmd/root.go`

- [ ] **Step 1: Create workspace.go**

Create `apps/cli/cmd/workspace.go`:

```go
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

var workspaceCmd = &cobra.Command{
	Use:   "workspace",
	Short: "Manage workspaces in the active environment",
}

var workspaceListCmd = &cobra.Command{
	Use:   "list",
	Short: "List workspaces in the active environment",
	RunE: func(cmd *cobra.Command, args []string) error {
		client, err := loadClient()
		if err != nil {
			return err
		}

		var workspaces []struct {
			Name      string   `json:"name"`
			Repos     []string `json:"repos"`
			Phase     string   `json:"phase"`
			Ready     bool     `json:"ready"`
			CreatedAt string   `json:"createdAt"`
		}
		if err := client.Query("workspace.list", nil, &workspaces); err != nil {
			return err
		}

		table := tablewriter.NewWriter(os.Stdout)
		table.SetHeader([]string{"Name", "Repos", "Phase", "Ready", "Created"})
		table.SetBorder(false)
		for _, w := range workspaces {
			ready := "No"
			if w.Ready {
				ready = "Yes"
			}
			table.Append([]string{w.Name, strings.Join(w.Repos, ", "), w.Phase, ready, w.CreatedAt})
		}
		table.Render()
		return nil
	},
}

var workspaceCreateCmd = &cobra.Command{
	Use:   "create <name>",
	Short: "Create a workspace in the active environment",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		repos, _ := cmd.Flags().GetStringArray("repo")
		sshKeyPath, _ := cmd.Flags().GetString("ssh-key")

		input := map[string]any{
			"name":  args[0],
			"repos": repos,
		}

		if sshKeyPath != "" {
			data, err := os.ReadFile(sshKeyPath)
			if err != nil {
				return fmt.Errorf("read SSH key: %w", err)
			}
			input["sshKey"] = string(data)
		}

		client, err := loadClient()
		if err != nil {
			return err
		}

		var result struct {
			Name      string `json:"name"`
			Namespace string `json:"namespace"`
		}
		if err := client.Mutation("workspace.create", input, &result); err != nil {
			return err
		}

		fmt.Printf("Created workspace %q in namespace %s\n", result.Name, result.Namespace)
		return nil
	},
}

var workspaceDeleteCmd = &cobra.Command{
	Use:   "delete <name>",
	Short: "Delete a workspace from the active environment",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		client, err := loadClient()
		if err != nil {
			return err
		}

		var result struct {
			Name string `json:"name"`
		}
		if err := client.Mutation("workspace.delete", map[string]string{"name": args[0]}, &result); err != nil {
			return err
		}

		fmt.Printf("Deleted workspace %q\n", args[0])
		return nil
	},
}

var workspaceForwardCmd = &cobra.Command{
	Use:   "forward <name>",
	Short: "Port-forward a workspace to localhost",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		localPort, _ := cmd.Flags().GetInt("local-port")

		cfg, err := config.Load()
		if err != nil {
			return err
		}

		client, err := loadClient()
		if err != nil {
			return err
		}

		var info struct {
			Namespace string `json:"namespace"`
			PodName   string `json:"podName"`
			Port      int    `json:"port"`
		}
		if err := client.Query("workspace.getForwardInfo", map[string]string{"name": args[0]}, &info); err != nil {
			return err
		}

		wsBase := strings.Replace(cfg.ServerURL, "https://", "wss://", 1)
		wsBase = strings.Replace(wsBase, "http://", "ws://", 1)
		wsURL := fmt.Sprintf("%s/portforward/%s/%s?port=%d", wsBase, info.Namespace, info.PodName, info.Port)

		fmt.Printf("Forwarding workspace %q → localhost:%d\n", args[0], localPort)
		return forward.StartTunnel(context.Background(), localPort, wsURL, cfg.APIKey)
	},
}

func init() {
	workspaceCreateCmd.Flags().StringArray("repo", nil, "Repository URL to clone (repeatable)")
	workspaceCreateCmd.Flags().String("ssh-key", "", "Path to SSH private key file")
	workspaceForwardCmd.Flags().Int("local-port", 8080, "Local port to listen on")

	workspaceCmd.AddCommand(workspaceListCmd)
	workspaceCmd.AddCommand(workspaceCreateCmd)
	workspaceCmd.AddCommand(workspaceDeleteCmd)
	workspaceCmd.AddCommand(workspaceForwardCmd)
}
```

- [ ] **Step 2: Register workspaceCmd in root.go**

Edit `apps/cli/cmd/root.go`. Replace the `Execute` function body:

```go
func Execute() {
	rootCmd.AddCommand(authCmd, envCmd, appCmd, workspaceCmd)
	if err := rootCmd.Execute(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
```

- [ ] **Step 3: Verify build**

```bash
cd apps/cli && go build -o /dev/null ./...
```

Expected: no output, exit 0.

- [ ] **Step 4: Commit**

```bash
git add apps/cli/cmd/workspace.go apps/cli/cmd/root.go
git commit -m "feat(cli): add workspace list/create/delete/forward commands"
```
