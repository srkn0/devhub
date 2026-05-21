package controller

import (
	"context"
	"fmt"
	"strings"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/utils/ptr"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	"github.com/srkn0/devhub-operator/internal/templates"
)

func labelsForWorkspace(name string) map[string]string {
	return map[string]string{
		"app.kubernetes.io/name":       "workspace",
		"app.kubernetes.io/instance":   name,
		"app.kubernetes.io/managed-by": "WorkspaceController",
	}
}

// Workspaces and AppInstances share the same K8s namespace (one per
// Environment). Without a prefix, a Workspace named "test"
// and an AppInstance named "test" both want to create a Service "test",
// a Deployment "test", etc. — the second one fails to reconcile.
//
// Workspaces get the prefix; AppInstances keep their bare names because
// users depend on the Service DNS shorthand (`psql -h postgres`, etc.).
// Workspaces are accessed through HTTPRoute hostnames so the underlying
// Service name is never user-typed and is safe to disambiguate.
//
// The hostname template (and therefore the user-facing URL) still uses
// the workspace's bare name — only the in-cluster object names carry the
// prefix.
const workspaceResourcePrefix = "ws-"

func workspaceServiceName(wsName string) string    { return workspaceResourcePrefix + wsName }
func workspaceDeploymentName(wsName string) string { return workspaceResourcePrefix + wsName }
func workspacePVCName(wsName string) string        { return workspaceResourcePrefix + wsName + "-config" }
func workspaceRouteName(wsName string) string      { return workspaceResourcePrefix + wsName }

// containerResources maps a Workspace.Spec.Resources (user-facing simple
// CPU/Memory strings) onto the standard ResourceRequirements shape. Falls
// back to defaultCPU / defaultMem when the user didn't specify a value;
// requests are pinned smaller than limits to give the scheduler headroom.
//
// Always-set limits matter: Environment's ResourceQuota declares
// hard caps on limits.cpu and limits.memory, so a pod without per-container
// limits is rejected at admission. Callers pass the request profile so a
// future "big" workspace type can ask for more than the workspace baseline.
//
// Parsing returns an error rather than panicking: spec.CPU / spec.Memory are
// user-supplied, and resource.MustParse panics on any string the CRD pattern
// fails to catch — which would wedge the reconcile in a panic loop. The error
// surfaces as a DeploymentFailed condition on the Workspace instead.
func containerResources(spec devhubv1alpha1.Resources, defaultCPU, defaultMem, requestCPU, requestMem string) (corev1.ResourceRequirements, error) {
	cpu := spec.CPU
	if cpu == "" {
		cpu = defaultCPU
	}
	mem := spec.Memory
	if mem == "" {
		mem = defaultMem
	}
	limitCPU, err := resource.ParseQuantity(cpu)
	if err != nil {
		return corev1.ResourceRequirements{}, fmt.Errorf("invalid cpu quantity %q: %w", cpu, err)
	}
	limitMem, err := resource.ParseQuantity(mem)
	if err != nil {
		return corev1.ResourceRequirements{}, fmt.Errorf("invalid memory quantity %q: %w", mem, err)
	}
	reqCPU, err := resource.ParseQuantity(requestCPU)
	if err != nil {
		return corev1.ResourceRequirements{}, fmt.Errorf("invalid request cpu quantity %q: %w", requestCPU, err)
	}
	reqMem, err := resource.ParseQuantity(requestMem)
	if err != nil {
		return corev1.ResourceRequirements{}, fmt.Errorf("invalid request memory quantity %q: %w", requestMem, err)
	}
	return corev1.ResourceRequirements{
		Limits: corev1.ResourceList{
			corev1.ResourceCPU:    limitCPU,
			corev1.ResourceMemory: limitMem,
		},
		Requests: corev1.ResourceList{
			corev1.ResourceCPU:    reqCPU,
			corev1.ResourceMemory: reqMem,
		},
	}, nil
}

// reconcilePVC ensures the workspace's config PVC exists. Spec fields are only
// written on create — PVC spec is largely immutable post-creation (storage can
// expand but not shrink; access modes are fixed).
func (r *WorkspaceReconciler) reconcilePVC(ctx context.Context, ws *devhubv1alpha1.Workspace) error {
	pvc := &corev1.PersistentVolumeClaim{
		ObjectMeta: metav1.ObjectMeta{Name: workspacePVCName(ws.Name), Namespace: ws.Namespace},
	}
	_, err := controllerutil.CreateOrUpdate(ctx, r.Client, pvc, func() error {
		if pvc.Spec.AccessModes == nil {
			pvc.Spec.AccessModes = []corev1.PersistentVolumeAccessMode{corev1.ReadWriteOnce}
		}
		if pvc.Spec.Resources.Requests == nil {
			pvc.Spec.Resources.Requests = corev1.ResourceList{
				corev1.ResourceStorage: resource.MustParse("20Gi"),
			}
		}
		return controllerutil.SetControllerReference(ws, pvc, r.Scheme)
	})
	return err
}

// reconcileDeployment ensures the workspace Deployment matches the desired
// spec produced by buildWorkspaceDeployment. CreateOrUpdate compares-and-skips
// when the spec already matches; if it differs (e.g. user bumped cpu) the
// Deployment rolls. This is the fix for the old "Create + IgnoreAlreadyExists"
// pattern that silently leaked drift.
func (r *WorkspaceReconciler) reconcileDeployment(ctx context.Context, ws *devhubv1alpha1.Workspace) error {
	desired, err := buildWorkspaceDeployment(ws)
	if err != nil {
		return err
	}
	dep := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: workspaceDeploymentName(ws.Name), Namespace: ws.Namespace},
	}
	_, err = controllerutil.CreateOrUpdate(ctx, r.Client, dep, func() error {
		// Same defaults-preserving copy strategy used in appinstance_apply.go.
		// `dep.Spec = desired.Spec` would clobber server defaults; also
		// `dep.Labels = desired.Labels` would wipe server-added bookkeeping
		// (deployment.kubernetes.io/revision). Use additive merge.
		dep.Labels = mergeStringMap(dep.Labels, desired.Labels)
		dep.Annotations = mergeStringMap(dep.Annotations, desired.Annotations)
		if desired.Spec.Replicas != nil {
			dep.Spec.Replicas = desired.Spec.Replicas
		}
		dep.Spec.Selector = desired.Spec.Selector
		dep.Spec.Template.ObjectMeta.Labels = mergeStringMap(dep.Spec.Template.ObjectMeta.Labels, desired.Spec.Template.ObjectMeta.Labels)
		dep.Spec.Template.ObjectMeta.Annotations = mergeStringMap(dep.Spec.Template.ObjectMeta.Annotations, desired.Spec.Template.ObjectMeta.Annotations)
		dep.Spec.Template.Spec.Containers = desired.Spec.Template.Spec.Containers
		dep.Spec.Template.Spec.InitContainers = desired.Spec.Template.Spec.InitContainers
		dep.Spec.Template.Spec.Volumes = desired.Spec.Template.Spec.Volumes
		if desired.Spec.Template.Spec.SecurityContext != nil {
			dep.Spec.Template.Spec.SecurityContext = desired.Spec.Template.Spec.SecurityContext
		}
		// Copy AutomountServiceAccountToken when desired sets it explicitly
		// (incl. to false). Without this, hardenPodSpec's `automount=false`
		// silently falls on the floor and the workspace pod comes up with
		// the SA token mounted anyway.
		if desired.Spec.Template.Spec.AutomountServiceAccountToken != nil {
			dep.Spec.Template.Spec.AutomountServiceAccountToken = desired.Spec.Template.Spec.AutomountServiceAccountToken
		}
		return controllerutil.SetControllerReference(ws, dep, r.Scheme)
	})
	return err
}

// reconcileService ensures the workspace Service exposes port 8443. ClusterIP
// is immutable but Selector and Ports are mutable; setting them unconditionally
// is safe because CreateOrUpdate diffs and skips the Update when nothing changed.
func (r *WorkspaceReconciler) reconcileService(ctx context.Context, ws *devhubv1alpha1.Workspace) error {
	svc := &corev1.Service{
		ObjectMeta: metav1.ObjectMeta{Name: workspaceServiceName(ws.Name), Namespace: ws.Namespace},
	}
	_, err := controllerutil.CreateOrUpdate(ctx, r.Client, svc, func() error {
		svc.Spec.Selector = labelsForWorkspace(ws.Name)
		svc.Spec.Ports = []corev1.ServicePort{{
			Name: "workspace",
			Port: 8443,
		}}
		return controllerutil.SetControllerReference(ws, svc, r.Scheme)
	})
	return err
}

// deploymentReady reads the owned Deployment from the cache and reports
// whether at least one replica is Ready.
func (r *WorkspaceReconciler) deploymentReady(ctx context.Context, ws *devhubv1alpha1.Workspace) (bool, error) {
	dep := &appsv1.Deployment{}
	if err := r.Get(ctx, client.ObjectKey{Name: workspaceDeploymentName(ws.Name), Namespace: ws.Namespace}, dep); err != nil {
		return false, client.IgnoreNotFound(err)
	}
	return dep.Status.ReadyReplicas > 0, nil
}

// buildWorkspaceDeployment renders the desired Deployment shape for ws. Pure
// function — no client access — making it trivial to unit-test.
//
// PROXY_DOMAIN deliberately unset: code-server falls back to path-based port
// proxying at <host>/proxy/<port>/, which the existing HTTPRoute + wildcard
// cert already cover. Setting PROXY_DOMAIN would generate <port>.<host> URLs
// that need a deeper wildcard + per-workspace cert that we don't have.
func buildWorkspaceDeployment(ws *devhubv1alpha1.Workspace) (*appsv1.Deployment, error) {
	ls := labelsForWorkspace(ws.Name)

	env := []corev1.EnvVar{
		{Name: "PUID", Value: "1000"},
		{Name: "PGID", Value: "1000"},
		{Name: "TZ", Value: "Europe/Berlin"},
	}

	res, err := containerResources(ws.Spec.Resources, "1", "1Gi", "100m", "256Mi")
	if err != nil {
		return nil, err
	}

	containers := []corev1.Container{{
		Image:           "linuxserver/code-server",
		Name:            "workspace",
		Env:             env,
		ImagePullPolicy: corev1.PullIfNotPresent,
		Ports: []corev1.ContainerPort{{
			ContainerPort: 8443,
			Name:          "workspace",
		}},
		VolumeMounts: []corev1.VolumeMount{
			{Name: "config", MountPath: "/config"},
		},
		// Resources must be set: Environment's ResourceQuota
		// declares hard limits on limits.cpu/limits.memory, and without
		// per-container limits Kubernetes refuses to create the Pod.
		Resources: res,
	}}

	volumes := []corev1.Volume{{
		Name: "config",
		VolumeSource: corev1.VolumeSource{
			PersistentVolumeClaim: &corev1.PersistentVolumeClaimVolumeSource{
				ClaimName: workspacePVCName(ws.Name),
			},
		},
	}}

	initContainers := buildGitInitContainers(ws, &volumes)

	dep := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{
			// Match the name the caller (reconcileWorkspaceDeployment) keys
			// CreateOrUpdate on; a bare ws.Name here was dead/misleading.
			Name:      workspaceDeploymentName(ws.Name),
			Namespace: ws.Namespace,
			Labels:    ls,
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

	templates.HardenPodSpec(&dep.Spec.Template.Spec)
	return dep, nil
}

// buildGitInitContainers builds the optional init container that clones the
// workspace's repositories on first start. Two branches:
//   - SSH-key path: mounts a Secret, configures ssh-keyscan + known_hosts.
//   - Public-clone path: no SSH key, no known_hosts dance.
//
// volumes is passed by pointer so the SSH-key path can append a Volume for
// the secret mount. Returns the slice of init containers (may be empty).
func buildGitInitContainers(ws *devhubv1alpha1.Workspace, volumes *[]corev1.Volume) []corev1.Container {
	if len(ws.Spec.Repositories) == 0 {
		return nil
	}

	urls := make([]string, 0, len(ws.Spec.Repositories))
	for _, repo := range ws.Spec.Repositories {
		urls = append(urls, repo.URL)
	}
	repoList := strings.Join(urls, ",")

	if ws.Spec.SSHKeySecretRef != nil {
		*volumes = append(*volumes, corev1.Volume{
			Name: "ssh-key",
			VolumeSource: corev1.VolumeSource{
				Secret: &corev1.SecretVolumeSource{
					SecretName:  ws.Spec.SSHKeySecretRef.Name,
					DefaultMode: ptr.To(int32(0600)),
				},
			},
		})
		return []corev1.Container{{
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
			// Same quota constraint as the main container — without
			// limits the Pod is rejected at admission.
			Resources: gitInitResources(),
		}}
	}

	return []corev1.Container{{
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
		Resources: gitInitResources(),
	}}
}

// gitInitResources sets modest limits on the short-lived clone init container.
// Hardcoded rather than user-tunable — the workspace's Spec.Resources is for
// the long-running code-server container.
func gitInitResources() corev1.ResourceRequirements {
	return corev1.ResourceRequirements{
		Limits: corev1.ResourceList{
			corev1.ResourceCPU:    resource.MustParse("500m"),
			corev1.ResourceMemory: resource.MustParse("256Mi"),
		},
		Requests: corev1.ResourceList{
			corev1.ResourceCPU:    resource.MustParse("50m"),
			corev1.ResourceMemory: resource.MustParse("64Mi"),
		},
	}
}
