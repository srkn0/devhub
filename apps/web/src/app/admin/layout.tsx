import { redirect } from "next/navigation";

import { getServerSession, isAdmin } from "@/lib/session-server";

// Gates the entire /admin subtree on platform-admin role. A non-admin lands
// on the dashboard with no leak about what the URL might have served.
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await getServerSession();
  if (!session?.user) redirect("/login");
  if (!isAdmin(session)) redirect("/");
  return <>{children}</>;
}
