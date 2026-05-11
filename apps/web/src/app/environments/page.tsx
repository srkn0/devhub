import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";
import EnvironmentsClient from "./environments-client";

export default async function EnvironmentsPage() {
  const session = await authClient.getSession({
    fetchOptions: { headers: await headers() },
  });

  if (!session?.data?.user) redirect("/login");

  const user = session.data.user as { role?: string };
  if (user.role !== "admin") redirect("/dashboard");

  return (
    <div className="p-6">
      <h1 className="mb-4 text-2xl font-bold">Developer Environments</h1>
      <EnvironmentsClient />
    </div>
  );
}
