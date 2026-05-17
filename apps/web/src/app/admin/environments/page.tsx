import type { Metadata } from "next";

import AdminEnvironmentsClient from "./admin-environments-client";

export const metadata: Metadata = { title: "Admin · Environments" };

export default function Page() {
  return <AdminEnvironmentsClient />;
}
