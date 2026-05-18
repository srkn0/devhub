import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getServerSession } from "@/lib/session-server";

import OnboardingClient from "./onboarding-client";

export const metadata: Metadata = { title: "Welcome" };

export default async function OnboardingPage() {
  const session = await getServerSession();
  if (!session?.user) redirect("/login");
  return <OnboardingClient userName={session.user.name ?? "you"} userEmail={session.user.email ?? ""} />;
}
