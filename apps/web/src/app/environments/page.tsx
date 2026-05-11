import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";
import EnvironmentsClient from "./environments-client";

export default async function EnvironmentsPage() {
  const session = await authClient.getSession({
    fetchOptions: {
      headers: await headers(),
      throw: true,
    },
  });
  if (!session?.user) redirect("/login");

  const isAdmin = (session.user as { role?: string }).role === "admin";

  return (
    <div className="p-6">
      <h1 className="mb-4 text-2xl font-bold">Developer Environments</h1>
      <EnvironmentsClient isAdmin={isAdmin} />
    </div>
  );
}
