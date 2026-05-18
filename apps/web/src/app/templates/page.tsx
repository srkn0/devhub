import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getServerSession, isAdmin } from "@/lib/session-server";
import TemplatesClient from "./templates-client";

export const metadata: Metadata = { title: "Templates" };

export default async function TemplatesPage() {
  const session = await getServerSession();
  if (!session?.user) redirect("/login");
  return <TemplatesClient isAdmin={isAdmin(session)} userId={session.user.id} />;
}
