import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";

import OnboardingClient from "./onboarding-client";

export const metadata: Metadata = { title: "Welcome" };

export default async function OnboardingPage() {
  const session = await authClient.getSession({
    fetchOptions: { headers: await headers(), throw: true },
  });
  if (!session?.user) redirect("/login");
  return <OnboardingClient userName={session.user.name ?? "you"} userEmail={session.user.email ?? ""} />;
}
