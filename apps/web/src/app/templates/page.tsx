import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";
import TemplatesClient from "./templates-client";

export default async function TemplatesPage() {
  const session = await authClient.getSession({
    fetchOptions: { headers: await headers(), throw: true },
  });
  if (!session?.user) redirect("/login");
  if ((session.user as { role?: string }).role !== "admin") redirect("/dashboard");

  return (
    <div className="p-6">
      <h1 className="mb-4 text-2xl font-bold">App Templates</h1>
      <TemplatesClient />
    </div>
  );
}
