import type { Metadata } from "next";

import AdminInstancesListClient from "./admin-instances-list-client";

export const metadata: Metadata = { title: "Admin · App instances" };

export default function Page() {
  return <AdminInstancesListClient />;
}
