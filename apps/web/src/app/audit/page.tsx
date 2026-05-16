import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";
import { isAdmin } from "@/lib/session";

import AuditClient from "./audit-client";

export const metadata: Metadata = { title: "Audit log" };

export default async function AuditPage() {
  const session = await authClient.getSession({
    fetchOptions: { headers: await headers(), throw: true },
  });
  if (!session?.user) redirect("/login");
  if (!isAdmin(session)) redirect("/");
  return <AuditClient />;
}
