import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getServerSession } from "@/lib/session-server";

import LoginClient from "./login-client";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string }>;
}) {
  const session = await getServerSession();
  if (session?.user) redirect("/");
  const sp = await searchParams;
  return <LoginClient initialMode={sp.mode === "signup" ? "signup" : "signin"} />;
}
