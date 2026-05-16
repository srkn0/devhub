import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";
import TemplatesClient from "./templates-client";

export default async function TemplatesPage() {
  const session = await authClient.getSession({
    fetchOptions: { headers: await headers(), throw: true },
  });
  if (!session?.user) redirect("/login");
  const isAdmin = (session.user as { role?: string }).role === "admin";
  const userId = session.user.id;
  return <TemplatesClient isAdmin={isAdmin} userId={userId} />;
}
