import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";

import TemplateDetailClient from "./template-detail-client";

export default async function TemplateDetailPage({ params }: { params: Promise<{ name: string }> }) {
  const session = await authClient.getSession({
    fetchOptions: { headers: await headers(), throw: true },
  });
  if (!session?.user) redirect("/login");
  const isAdmin = (session.user as { role?: string }).role === "admin";
  const userId = session.user.id;
  const { name } = await params;
  return <TemplateDetailClient name={name} isAdmin={isAdmin} userId={userId} />;
}
