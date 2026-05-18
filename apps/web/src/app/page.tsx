import { redirect } from "next/navigation";

import { getServerSession } from "@/lib/session-server";

import { Dashboard } from "./dashboard";

export default async function Home() {
  const session = await getServerSession();
  if (!session?.user) redirect("/login");
  return <Dashboard />;
}
