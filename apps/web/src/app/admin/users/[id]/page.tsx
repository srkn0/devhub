import type { Metadata } from "next";

import AdminUserDetailClient from "./admin-user-detail-client";

export const metadata: Metadata = { title: "Admin · User" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <AdminUserDetailClient userId={id} />;
}
