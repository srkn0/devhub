import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getActiveOrgId, getServerSession } from "@/lib/session-server";

import WorkspaceDetailClient from "./workspace-detail-client";

export async function generateMetadata({ params }: { params: Promise<{ name: string }> }): Promise<Metadata> {
  const { name } = await params;
  return { title: `${name} · Workspace` };
}

export default async function WorkspaceDetailPage({ params }: { params: Promise<{ name: string }> }) {
  const session = await getServerSession();
  if (!session?.user) redirect("/login");
  const activeOrgId = getActiveOrgId(session);
  if (!activeOrgId) redirect("/onboarding");
  const { name } = await params;
  return <WorkspaceDetailClient name={name} />;
}
