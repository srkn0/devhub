import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";
import NewInstanceClient from "./new-instance-client";

export default async function NewInstancePage() {
  const session = await authClient.getSession({
    fetchOptions: { headers: await headers(), throw: true },
  });
  if (!session?.user) redirect("/login");
  if (!(session.session as any).activeOrganizationId) redirect("/environments");

  return (
    <div className="p-6">
      <h1 className="mb-4 text-2xl font-bold">Deploy App</h1>
      <NewInstanceClient />
    </div>
  );
}
