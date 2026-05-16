package controller

import (
	"strings"

	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	"github.com/srkn0/devhub-operator/internal/templates"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/utils/ptr"
)

func (r *WorkspaceReconciler) deploymentForWorkspace(workspace *devhubv1alpha1.Workspace) (*appsv1.Deployment, error) {
	ls := labelsForWorkspace(workspace.Name)

	// PROXY_DOMAIN deliberately unset: code-server falls back to path-based
	// port proxying at <host>/proxy/<port>/, which our existing HTTPRoute +
	// wildcard cert already cover. Setting PROXY_DOMAIN would make code-server
	// generate <port>.<host> URLs that need a deeper wildcard + per-workspace
	// cert that we don't have.
	env := []corev1.EnvVar{
		{Name: "PUID", Value: "1000"},
		{Name: "PGID", Value: "1000"},
		{Name: "TZ", Value: "Europe/Berlin"},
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

	templates.HardenPodSpec(&dep.Spec.Template.Spec)
	return dep, nil
}
