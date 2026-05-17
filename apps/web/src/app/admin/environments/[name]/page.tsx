import type { Metadata } from "next";

import AdminEnvDetailClient from "./admin-env-detail-client";

export const metadata: Metadata = { title: "Admin · Environment" };

export default async function Page({ params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  return <AdminEnvDetailClient envName={name} />;
}
