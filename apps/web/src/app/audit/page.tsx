import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getServerSession, isAdmin } from "@/lib/session-server";

import AuditClient from "./audit-client";

export const metadata: Metadata = { title: "Audit log" };

export default async function AuditPage() {
  const session = await getServerSession();
  if (!session?.user) redirect("/login");
  if (!isAdmin(session)) redirect("/");
  return <AuditClient />;
}
