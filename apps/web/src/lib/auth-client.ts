import { createAuthClient } from "better-auth/react";
import { adminClient, organizationClient } from "better-auth/client/plugins";

// Browser: leave baseURL unset so calls go to the same origin (where
// proxy.ts rewrites /api/auth/* to SERVER_URL at request time).
// Server (RSC/SSR): Node's fetch can't resolve a relative path, so we
// need an absolute URL. SERVER_URL is the in-cluster Service DNS — same
// place the proxy rewrites to.
export const authClient = createAuthClient({
  baseURL: typeof window === "undefined" ? process.env.SERVER_URL : undefined,
  plugins: [adminClient(), organizationClient()],
});
