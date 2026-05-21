import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getServerSession, isAdmin } from "@/lib/session-server";

import EditTemplateClient from "./edit-template-client";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ name: string }>;
}): Promise<Metadata> {
  const { name } = await params;
  return { title: `Edit ${name} · Template` };
}

export default async function EditTemplatePage({
  params,
}: {
  params: Promise<{ name: string }>;
}) {
  const session = await getServerSession();
  if (!session?.user) redirect("/login");
  const { name } = await params;
  return (
    <EditTemplateClient name={name} isAdmin={isAdmin(session)} userId={session.user.id} />
  );
}
