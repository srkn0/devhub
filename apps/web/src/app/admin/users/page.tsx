import type { Metadata } from "next";

import AdminUsersClient from "./admin-users-client";

export const metadata: Metadata = { title: "Admin · Users" };

export default function Page() {
  return <AdminUsersClient />;
}
