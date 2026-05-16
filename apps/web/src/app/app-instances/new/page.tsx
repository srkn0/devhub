import { headers } from "next/headers";
import { redirect } from "next/navigation";

import type { Metadata } from "next";

import { authClient } from "@/lib/auth-client";
import { getActiveOrgId } from "@/lib/session";

import NewInstanceClient from "./new-instance-client";

export const metadata: Metadata = { title: "Deploy app" };

export default async function NewInstancePage({ searchParams }: { searchParams: Promise<{ template?: string }> }) {
  const session = await authClient.getSession({
    fetchOptions: { headers: await headers(), throw: true },
  });
  if (!session?.user) redirect("/login");
  const activeOrgId = getActiveOrgId(session);
  if (!activeOrgId) redirect("/onboarding");
  const sp = await searchParams;
  return <NewInstanceClient initialTemplate={sp.template ?? null} />;
}
