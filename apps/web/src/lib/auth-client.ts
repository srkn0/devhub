import { createAuthClient } from "better-auth/react";
import { adminClient, organizationClient } from "better-auth/client/plugins";

// No baseURL — client uses relative `/api/auth/*` paths and Next.js rewrites
// proxy them to the server pod.
export const authClient = createAuthClient({
  plugins: [adminClient(), organizationClient()],
});
