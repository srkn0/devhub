import { headers } from "next/headers";
import { redirect } from "next/navigation";

// Legacy route — the new deploy form lives at /app-instances/new (Phase 5).
// This page exists only to redirect existing links and OS tabs.
export default async function LegacyDeployRedirect() {
  void headers;
  redirect("/app-instances/new");
}
