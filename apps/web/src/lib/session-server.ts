import { headers } from "next/headers";

import type { Session } from "./session";

// Read the Better-Auth session in a server context (RSC, route handlers,
// server actions). Bypasses authClient (better-auth/react) by going
// straight to the auth HTTP endpoint with the inbound cookie.
//
// We don't reuse authClient here because better-auth/react keeps a
// module-scope nanostore atom for the session, and proxy.mjs's onSuccess
// hook can update that atom on every getSession call (see
// node_modules/better-auth/dist/client/proxy.mjs). In a Node.js process
// shared by many concurrent users, that's a cross-request leak vector.
// A bare fetch with the per-request cookie has no shared state.
export async function getServerSession(): Promise<Session | null> {
  const h = await headers();
  const cookie = h.get("cookie");
  if (!cookie) return null;

  const serverUrl = process.env.SERVER_URL;
  if (!serverUrl) return null;

  const res = await fetch(new URL("/api/auth/get-session", serverUrl), {
    headers: { cookie },
    cache: "no-store",
    // Don't dedupe across the request — every caller wants a fresh check.
    next: { revalidate: 0 },
  });
  if (!res.ok) return null;

  // /api/auth/get-session returns 200 with an empty body when there's no
  // session, not 401. Don't blow up on JSON.parse("").
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as Session;
  } catch {
    return null;
  }
}

export { getActiveOrgId, getUserRole, isAdmin } from "./session";
export type { Session };
