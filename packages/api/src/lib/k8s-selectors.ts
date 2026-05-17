/**
 * Label selectors for the two kinds of workloads devhub deploys. Centralised
 * so the routers and the pod/event/metrics helpers agree on what counts as
 * "owned by this AppInstance / Workspace". Without these, name-prefix
 * filtering would let an instance named `pg` see pods of `pg-api`.
 *
 * Keep in sync with:
 *   - apps/operator/internal/templates/builtin.go     (`labels()`)
 *   - apps/operator/internal/controller/workspace_helpers.go (`labelsForWorkspace`)
 */

export function appInstancePodSelector(name: string): string {
  return `app.kubernetes.io/name=${name},app.kubernetes.io/managed-by=devhub`;
}

export function workspacePodSelector(name: string): string {
  return `app.kubernetes.io/name=workspace,app.kubernetes.io/instance=${name},app.kubernetes.io/managed-by=WorkspaceController`;
}
