/**
 * Canonical audit-log action strings — the single source of truth shared by
 * every `writeAudit()` call and every audit query.
 *
 * Readers and writers MUST import from here instead of hand-typing literals.
 * `WriteAuditOpts.action` is typed as `AuditAction`, so a writer that drifts
 * from this list fails to compile. The admin instance-detail audit slice was
 * silently empty because the query filtered the prefix `"appinstance."` while
 * the writers emitted `"instance."` — exactly the drift this module prevents.
 *
 * Actions are namespaced `<resource>.<verb>`. `AUDIT_PREFIX` holds the
 * `startsWith` prefixes that per-resource audit queries filter on.
 */

export const AUDIT_PREFIX = {
  instance: "instance.",
  workspace: "workspace.",
  template: "template.",
  env: "env.",
} as const;

export const AUDIT_ACTIONS = {
  // AppInstance — tenant-initiated
  instanceCreate: "instance.create",
  instanceUpdate: "instance.update",
  instanceDelete: "instance.delete",
  instanceRestart: "instance.restart",
  instanceCredentialsRead: "instance.credentials.read",
  instanceLogsRead: "instance.logs.read",
  // Workspace — tenant-initiated
  workspaceCreate: "workspace.create",
  workspaceUpdate: "workspace.update",
  workspaceDelete: "workspace.delete",
  workspaceRestart: "workspace.restart",
  // AppTemplate
  templateCreate: "template.create",
  templateUpdate: "template.update",
  templateDelete: "template.delete",
  // Environment
  envCreate: "env.create",
  envDelete: "env.delete",
  envMemberAdd: "env.member.add",
  envMemberRemove: "env.member.remove",
  envMemberLeave: "env.member.leave",
  // Platform-admin actions — kept under the `admin.` namespace so the audit
  // view can distinguish them from the tenant-initiated verbs above.
  adminInstanceDelete: "admin.appinstance.delete",
  adminWorkspaceDelete: "admin.workspace.delete",
  adminEnvironmentDelete: "admin.environment.delete",
  adminEnvironmentSetQuota: "admin.environment.setQuota",
  adminUserSetRole: "admin.user.setRole",
  adminUserBan: "admin.user.ban",
  adminUserUnban: "admin.user.unban",
  adminUserDelete: "admin.user.delete",
  // Authorization
  accessDenied: "access.denied",
} as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];
