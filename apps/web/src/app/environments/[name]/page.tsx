import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getServerSession } from "@/lib/session-server";

import EnvironmentDetailClient from "./environment-detail-client";

export async function generateMetadata({ params }: { params: Promise<{ name: string }> }): Promise<Metadata> {
  const { name } = await params;
  return { title: `${name} · Environment` };
}

export default async function EnvironmentDetailPage({ params }: { params: Promise<{ name: string }> }) {
  const session = await getServerSession();
  if (!session?.user) redirect("/login");
  const { name } = await params;
  return <EnvironmentDetailClient name={name} />;
}
