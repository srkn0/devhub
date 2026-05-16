import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";

import WorkspaceDetailClient from "./workspace-detail-client";

export default async function WorkspaceDetailPage({ params }: { params: Promise<{ name: string }> }) {
  const session = await authClient.getSession({
    fetchOptions: { headers: await headers(), throw: true },
  });
  if (!session?.user) redirect("/login");
  const activeOrgId = (session.session as { activeOrganizationId?: string }).activeOrganizationId;
  if (!activeOrgId) redirect("/onboarding");
  const { name } = await params;
  return <WorkspaceDetailClient name={name} />;
}
