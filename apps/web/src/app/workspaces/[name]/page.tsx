import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";
import { getActiveOrgId } from "@/lib/session";

import WorkspaceDetailClient from "./workspace-detail-client";

export async function generateMetadata({ params }: { params: Promise<{ name: string }> }): Promise<Metadata> {
  const { name } = await params;
  return { title: `${name} · Workspace` };
}

export default async function WorkspaceDetailPage({ params }: { params: Promise<{ name: string }> }) {
  const session = await authClient.getSession({
    fetchOptions: { headers: await headers(), throw: true },
  });
  if (!session?.user) redirect("/login");
  const activeOrgId = getActiveOrgId(session);
  if (!activeOrgId) redirect("/onboarding");
  const { name } = await params;
  return <WorkspaceDetailClient name={name} />;
}
