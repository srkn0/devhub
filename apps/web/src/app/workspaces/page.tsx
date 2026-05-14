import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";
import WorkspacesClient from "./workspaces-client";

export default async function WorkspacesPage() {
  const session = await authClient.getSession({
    fetchOptions: { headers: await headers(), throw: true },
  });
  if (!session?.user) redirect("/login");

  return (
    <div className="p-6">
      <h1 className="mb-4 text-2xl font-bold">Workspaces</h1>
      <WorkspacesClient />
    </div>
  );
}
