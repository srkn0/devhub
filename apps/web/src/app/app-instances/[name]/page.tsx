import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";
import { getActiveOrgId } from "@/lib/session";

import InstanceDetailClient from "./instance-detail-client";

interface InstanceDetailPageProps {
  params: Promise<{ name: string }>;
}

export async function generateMetadata({ params }: InstanceDetailPageProps): Promise<Metadata> {
  const { name } = await params;
  return { title: `${name} · App instance` };
}

export default async function InstanceDetailPage({ params }: InstanceDetailPageProps) {
  const session = await authClient.getSession({
    fetchOptions: { headers: await headers(), throw: true },
  });
  if (!session?.user) redirect("/login");
  const activeOrgId = getActiveOrgId(session);
  if (!activeOrgId) redirect("/onboarding");
  const { name } = await params;
  return <InstanceDetailClient name={name} />;
}
