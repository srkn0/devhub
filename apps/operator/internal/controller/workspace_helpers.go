package controller

func labelsForWorkspace(name string) map[string]string {
	return map[string]string{
		"app.kubernetes.io/name":       "workspace",
		"app.kubernetes.io/instance":   name,
		"app.kubernetes.io/managed-by": "WorkspaceController",
	}
}
