import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";
import { isAdmin } from "@/lib/session";

import TemplateDetailClient from "./template-detail-client";

export async function generateMetadata({ params }: { params: Promise<{ name: string }> }): Promise<Metadata> {
  const { name } = await params;
  return { title: `${name} · Template` };
}

export default async function TemplateDetailPage({ params }: { params: Promise<{ name: string }> }) {
  const session = await authClient.getSession({
    fetchOptions: { headers: await headers(), throw: true },
  });
  if (!session?.user) redirect("/login");
  const { name } = await params;
  return <TemplateDetailClient name={name} isAdmin={isAdmin(session)} userId={session.user.id} />;
}
