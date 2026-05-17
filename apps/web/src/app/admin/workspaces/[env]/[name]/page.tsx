import type { Metadata } from "next";

import AdminWorkspaceDetailClient from "./admin-workspace-detail-client";

export const metadata: Metadata = { title: "Admin · Workspace" };

export default async function Page({
  params,
}: {
  params: Promise<{ env: string; name: string }>;
}) {
  const { env, name } = await params;
  return <AdminWorkspaceDetailClient envName={env} name={name} />;
}
