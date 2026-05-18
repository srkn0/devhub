import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getServerSession } from "@/lib/session-server";

import SettingsClient from "./settings-client";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  const session = await getServerSession();
  if (!session?.user) redirect("/login");
  return <SettingsClient name={session.user.name ?? ""} email={session.user.email ?? ""} />;
}
