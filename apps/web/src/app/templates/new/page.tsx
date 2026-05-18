import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getServerSession } from "@/lib/session-server";

import NewTemplateClient from "./new-template-client";

export const metadata: Metadata = { title: "New template" };

export default async function NewTemplatePage() {
  const session = await getServerSession();
  if (!session?.user) redirect("/login");
  return <NewTemplateClient />;
}
