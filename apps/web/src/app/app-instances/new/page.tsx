import { redirect } from "next/navigation";

import type { Metadata } from "next";

import { getActiveOrgId, getServerSession } from "@/lib/session-server";

import NewInstanceClient from "./new-instance-client";

export const metadata: Metadata = { title: "Deploy app" };

export default async function NewInstancePage({ searchParams }: { searchParams: Promise<{ template?: string }> }) {
  const session = await getServerSession();
  if (!session?.user) redirect("/login");
  const activeOrgId = getActiveOrgId(session);
  if (!activeOrgId) redirect("/onboarding");
  const sp = await searchParams;
  return <NewInstanceClient initialTemplate={sp.template ?? null} />;
}
