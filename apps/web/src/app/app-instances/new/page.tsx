import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";

import NewInstanceClient from "./new-instance-client";

export default async function NewInstancePage({ searchParams }: { searchParams: Promise<{ template?: string }> }) {
  const session = await authClient.getSession({
    fetchOptions: { headers: await headers(), throw: true },
  });
  if (!session?.user) redirect("/login");
  const activeOrgId = (session.session as { activeOrganizationId?: string }).activeOrganizationId;
  if (!activeOrgId) redirect("/onboarding");
  const sp = await searchParams;
  return <NewInstanceClient initialTemplate={sp.template ?? null} />;
}
