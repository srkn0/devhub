import type { Metadata } from "next";

import AdminOverviewClient from "./admin-overview-client";

export const metadata: Metadata = { title: "Admin" };

export default function Page() {
  return <AdminOverviewClient />;
}
