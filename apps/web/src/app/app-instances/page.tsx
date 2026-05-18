import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getServerSession } from "@/lib/session-server";

import AppInstancesClient from "./app-instances-client";

export const metadata: Metadata = { title: "App instances" };

export default async function AppInstancesPage() {
  const session = await getServerSession();
  if (!session?.user) redirect("/login");
  return <AppInstancesClient />;
}
