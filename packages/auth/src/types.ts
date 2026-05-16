import type { auth } from "./index";

/** The shape Better-Auth's `auth.api.getSession()` returns for a signed-in user. */
export type AppSession = NonNullable<Awaited<ReturnType<typeof auth.api.getSession>>>;

/**
 * Read `session.activeOrganizationId` from a Better-Auth session. The
 * organization plugin populates this field, but the type augmentation isn't
 * always picked up by downstream packages — keep the lone cast contained here.
 */
export function getActiveOrgId(session: AppSession | null | undefined): string | null {
  if (!session) return null;
  return (session.session as { activeOrganizationId?: string | null }).activeOrganizationId ?? null;
}

/**
 * Read the admin-plugin `role` field off a Better-Auth user. Returns `null`
 * for users with no role assigned.
 */
export function getUserRole(session: AppSession | null | undefined): string | null {
  if (!session) return null;
  return (session.user as { role?: string | null }).role ?? null;
}

/** True when the signed-in user has the admin role. */
export function isAdmin(session: AppSession | null | undefined): boolean {
  return getUserRole(session) === "admin";
}
