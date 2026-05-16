import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";

import NewTemplateClient from "./new-template-client";

export const metadata: Metadata = { title: "New template" };

export default async function NewTemplatePage() {
  const session = await authClient.getSession({
    fetchOptions: { headers: await headers(), throw: true },
  });
  if (!session?.user) redirect("/login");
  return <NewTemplateClient />;
}
