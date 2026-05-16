import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";

import AppInstancesClient from "./app-instances-client";

export const metadata: Metadata = { title: "App instances" };

export default async function AppInstancesPage() {
  const session = await authClient.getSession({
    fetchOptions: { headers: await headers(), throw: true },
  });
  if (!session?.user) redirect("/login");
  return <AppInstancesClient />;
}
