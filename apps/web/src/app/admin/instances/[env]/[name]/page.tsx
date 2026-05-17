import type { Metadata } from "next";

import AdminInstanceDetailClient from "./admin-instance-detail-client";

export const metadata: Metadata = { title: "Admin · App instance" };

export default async function Page({
  params,
}: {
  params: Promise<{ env: string; name: string }>;
}) {
  const { env, name } = await params;
  return <AdminInstanceDetailClient envName={env} name={name} />;
}
