import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getServerSession, isAdmin } from "@/lib/session-server";

import TemplateDetailClient from "./template-detail-client";

export async function generateMetadata({ params }: { params: Promise<{ name: string }> }): Promise<Metadata> {
  const { name } = await params;
  return { title: `${name} · Template` };
}

export default async function TemplateDetailPage({ params }: { params: Promise<{ name: string }> }) {
  const session = await getServerSession();
  if (!session?.user) redirect("/login");
  const { name } = await params;
  return <TemplateDetailClient name={name} isAdmin={isAdmin(session)} userId={session.user.id} />;
}
