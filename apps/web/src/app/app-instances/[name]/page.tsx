import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";

import InstanceDetailClient from "./instance-detail-client";

interface InstanceDetailPageProps {
  params: Promise<{ name: string }>;
}

export default async function InstanceDetailPage({ params }: InstanceDetailPageProps) {
  const session = await authClient.getSession({
    fetchOptions: { headers: await headers(), throw: true },
  });
  if (!session?.user) redirect("/login");
  const activeOrgId = (session.session as { activeOrganizationId?: string }).activeOrganizationId;
  if (!activeOrgId) redirect("/onboarding");
  const { name } = await params;
  return <InstanceDetailClient name={name} />;
}
