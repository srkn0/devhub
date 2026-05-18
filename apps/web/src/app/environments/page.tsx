import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getServerSession } from "@/lib/session-server";
import EnvironmentsClient from "./environments-client";

export const metadata: Metadata = { title: "Environments" };

export default async function EnvironmentsPage() {
  const session = await getServerSession();
  if (!session?.user) redirect("/login");
  return <EnvironmentsClient />;
}
