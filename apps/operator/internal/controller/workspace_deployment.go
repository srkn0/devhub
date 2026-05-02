package controller

import (
	devhubv1alpha1 "github.com/srkn0/devhub-operator/api/v1alpha1"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/utils/ptr"
	"strings"
)

func repoEnvValue(repos []devhubv1alpha1.RepositorySpec) string {
	parts := make([]string, 0, len(repos))
	for _, r := range repos {
		branch := r.Branch
		if branch == "" {
			branch = "main"
		}
		parts = append(parts, r.URL+"|"+branch)
	}
	return strings.Join(parts, ",")
}

// deploymentForWorkspace returns a Workspace Deployment object
func (r *WorkspaceReconciler) deploymentForWorkspace(
	workspace *devhubv1alpha1.Workspace) (*appsv1.Deployment, error) {
	ls := labelsForWorkspace()
	// Todo
	// add volume
	// add volumeMounts
	// add SSH sidecar
	// logic for pullling repo and add env vars for that
	// logic for handling SSH key securely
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

	volumes := []corev1.Volume{
		{
			Name: "config",
			VolumeSource: corev1.VolumeSource{
				EmptyDir: &corev1.EmptyDirVolumeSource{},
			},
		},
	}

	var initContainers []corev1.Container

	if workspace.Spec.SSHKeySecretRef != nil && len(workspace.Spec.Repositories) > 0 {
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

				# Key unter allen gängigen Namen ablegen – SSH probiert durch
				if [ -z "$(ls /ssh-key/ 2>/dev/null)" ]; then
				echo "ERROR: No SSH key found in /ssh-key/"
				exit 1
				fi

				cp /ssh-key/* /config/.ssh/id_ed25519
				cp /ssh-key/* /config/.ssh/id_rsa
				cp /ssh-key/* /config/.ssh/id_ecdsa
				chmod 600 /config/.ssh/id_ed25519 /config/.ssh/id_rsa /config/.ssh/id_ecdsa
				echo "SSH key loaded"

				# Repos iterieren: Format "url1|branch1,url2|branch2"
				echo "$GIT_REPOS" | tr ',' '\n' | while IFS='|' read -r GIT_REPO GIT_BRANCH; do
				GIT_REPO=$(echo "$GIT_REPO" | tr -d '[:space:]')
				GIT_BRANCH=$(echo "$GIT_BRANCH" | tr -d '[:space:]')

				echo "---"
				echo "Repo:   $GIT_REPO"
				echo "Branch: $GIT_BRANCH"

				# Hostname extrahieren und known_hosts befüllen (nur wenn nötig)
				GIT_HOST=$(echo "$GIT_REPO" | sed 's/git@//;s/:.*//')
				if ! grep -q "$GIT_HOST" /config/.ssh/known_hosts 2>/dev/null; then
					echo "Scanning host keys for: $GIT_HOST"
					for i in 1 2 3; do
					ssh-keyscan -t ed25519,ecdsa,rsa "$GIT_HOST" >> /config/.ssh/known_hosts 2>/dev/null && break
					echo "ssh-keyscan attempt $i failed, retrying..."
					sleep 2
					done
				fi

				if [ ! -s /config/.ssh/known_hosts ]; then
					echo "ERROR: ssh-keyscan failed, known_hosts is empty"
					exit 1
				fi

				chmod 600 /config/.ssh/known_hosts

				REPO_NAME=$(basename "$GIT_REPO" .git)
				SSH_CMD="ssh -i /config/.ssh/id_ed25519 -o UserKnownHostsFile=/config/.ssh/known_hosts -o StrictHostKeyChecking=yes"

				if [ -d /config/workspace/$REPO_NAME/.git ]; then
					echo "Repo $REPO_NAME already exists, skipping."
				else
					echo "Cloning $GIT_REPO into /config/workspace/$REPO_NAME..."
					GIT_SSH_COMMAND="$SSH_CMD" git clone --branch "$GIT_BRANCH" "$GIT_REPO" /config/workspace/$REPO_NAME
				fi
				done

				chown -R 1000:1000 /config/.ssh /config/workspace
			`},
			Env: []corev1.EnvVar{
				{Name: "GIT_REPOS", Value: repoEnvValue(workspace.Spec.Repositories)},
			},
			VolumeMounts: []corev1.VolumeMount{
				{Name: "ssh-key", MountPath: "/ssh-key", ReadOnly: true},
				{Name: "config", MountPath: "/config"},
			},
		})
	}

	dep := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{
			Name:      workspace.Name,
			Namespace: workspace.Namespace,
		},
		Spec: appsv1.DeploymentSpec{
			Replicas: ptr.To[int32](1),
			Selector: &metav1.LabelSelector{
				MatchLabels: ls,
			},
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{
					Labels: ls,
				},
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
