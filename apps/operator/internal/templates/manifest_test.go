package templates

import (
	"strings"
	"testing"
)

func TestParseManifestObjects_PodSecurity(t *testing.T) {
	cases := []struct {
		name      string
		inline    string
		wantErr   bool
		errSubstr string
	}{
		{
			name: "privileged Pod is rejected",
			inline: `
apiVersion: v1
kind: Pod
metadata:
  name: evil
spec:
  containers:
    - name: c
      image: busybox
      securityContext:
        privileged: true
`,
			wantErr:   true,
			errSubstr: "securityContext.privileged",
		},
		{
			name: "hostPath Deployment is rejected",
			inline: `
apiVersion: apps/v1
kind: Deployment
metadata:
  name: snoop
spec:
  template:
    spec:
      volumes:
        - name: node-root
          hostPath:
            path: /
      containers:
        - name: c
          image: busybox
`,
			wantErr:   true,
			errSubstr: "hostPath volume",
		},
		{
			name: "hostNetwork Pod is rejected",
			inline: `
apiVersion: v1
kind: Pod
metadata:
  name: netsnoop
spec:
  hostNetwork: true
  containers:
    - name: c
      image: busybox
`,
			wantErr:   true,
			errSubstr: "hostNetwork",
		},
		{
			name: "hostPort container is rejected",
			inline: `
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: portbind
spec:
  template:
    spec:
      containers:
        - name: c
          image: busybox
          ports:
            - containerPort: 80
              hostPort: 80
`,
			wantErr:   true,
			errSubstr: "hostPort",
		},
		{
			name: "allowPrivilegeEscalation initContainer is rejected",
			inline: `
apiVersion: batch/v1
kind: CronJob
metadata:
  name: cronescalate
spec:
  jobTemplate:
    spec:
      template:
        spec:
          initContainers:
            - name: init
              image: busybox
              securityContext:
                allowPrivilegeEscalation: true
          containers:
            - name: c
              image: busybox
`,
			wantErr:   true,
			errSubstr: "allowPrivilegeEscalation",
		},
		{
			name: "clean Deployment is accepted",
			inline: `
apiVersion: apps/v1
kind: Deployment
metadata:
  name: good
spec:
  template:
    spec:
      containers:
        - name: c
          image: busybox
          securityContext:
            privileged: false
            allowPrivilegeEscalation: false
`,
			wantErr: false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			objs, err := ParseManifestObjects("devhub-test", tc.inline)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected error, got nil (objs=%d)", len(objs))
				}
				if !strings.Contains(err.Error(), tc.errSubstr) {
					t.Fatalf("error %q does not contain %q", err.Error(), tc.errSubstr)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if len(objs) != 1 {
				t.Fatalf("expected 1 object, got %d", len(objs))
			}
			if ns := objs[0].GetNamespace(); ns != "devhub-test" {
				t.Fatalf("expected namespace pinned to devhub-test, got %q", ns)
			}
		})
	}
}
