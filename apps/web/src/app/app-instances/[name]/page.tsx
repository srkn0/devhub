import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getActiveOrgId, getServerSession } from "@/lib/session-server";

import InstanceDetailClient from "./instance-detail-client";

interface InstanceDetailPageProps {
  params: Promise<{ name: string }>;
}

export async function generateMetadata({ params }: InstanceDetailPageProps): Promise<Metadata> {
  const { name } = await params;
  return { title: `${name} · App instance` };
}

export default async function InstanceDetailPage({ params }: InstanceDetailPageProps) {
  const session = await getServerSession();
  if (!session?.user) redirect("/login");
  const activeOrgId = getActiveOrgId(session);
  if (!activeOrgId) redirect("/onboarding");
  const { name } = await params;
  return <InstanceDetailClient name={name} />;
}
