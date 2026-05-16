import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";

import EnvironmentDetailClient from "./environment-detail-client";

export default async function EnvironmentDetailPage({ params }: { params: Promise<{ name: string }> }) {
  const session = await authClient.getSession({
    fetchOptions: { headers: await headers(), throw: true },
  });
  if (!session?.user) redirect("/login");
  const { name } = await params;
  return <EnvironmentDetailClient name={name} />;
}
