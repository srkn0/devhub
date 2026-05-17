import type { Metadata } from "next";

import AdminWorkspacesListClient from "./admin-workspaces-list-client";

export const metadata: Metadata = { title: "Admin · Workspaces" };

export default function Page() {
  return <AdminWorkspacesListClient />;
}
