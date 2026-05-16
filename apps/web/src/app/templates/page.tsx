import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";
import { isAdmin } from "@/lib/session";
import TemplatesClient from "./templates-client";

export default async function TemplatesPage() {
  const session = await authClient.getSession({
    fetchOptions: { headers: await headers(), throw: true },
  });
  if (!session?.user) redirect("/login");
  return <TemplatesClient isAdmin={isAdmin(session)} userId={session.user.id} />;
}
