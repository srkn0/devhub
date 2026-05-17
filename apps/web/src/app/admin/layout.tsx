import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";
import { isAdmin } from "@/lib/session";

// Gates the entire /admin subtree on platform-admin role. A non-admin lands
// on the dashboard with no leak about what the URL might have served.
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await authClient.getSession({
    fetchOptions: { headers: await headers(), throw: true },
  });
  if (!session?.user) redirect("/login");
  if (!isAdmin(session)) redirect("/");
  return <>{children}</>;
}
