import { authClient } from "./auth-client";

/** The shape better-auth/react returns from useSession / getSession. */
export type Session = NonNullable<Awaited<ReturnType<typeof authClient.getSession>>["data"]>;

/**
 * Reads `session.activeOrganizationId` while keeping the lone `as` cast
 * contained here. The `organization` Better-Auth plugin populates this field
 * but the React-client type inference doesn't always surface it.
 */
export function getActiveOrgId(session: Session | null | undefined): string | null {
  if (!session) return null;
  return (session.session as { activeOrganizationId?: string | null }).activeOrganizationId ?? null;
}

/**
 * Reads the admin-plugin `role` field off a Better-Auth user.
 */
export function getUserRole(session: Session | null | undefined): string | null {
  if (!session) return null;
  return (session.user as { role?: string | null }).role ?? null;
}

/** True when the signed-in user has the admin role. */
export function isAdmin(session: Session | null | undefined): boolean {
  return getUserRole(session) === "admin";
}
