import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getServerSession } from "@/lib/session-server";
import WorkspacesClient from "./workspaces-client";

export const metadata: Metadata = { title: "Workspaces" };

export default async function WorkspacesPage() {
  const session = await getServerSession();
  if (!session?.user) redirect("/login");
  return <WorkspacesClient />;
}
