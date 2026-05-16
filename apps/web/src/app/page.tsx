import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { authClient } from "@/lib/auth-client";

import HomeOverview from "./home-overview";

export default async function Home() {
  const session = await authClient.getSession({
    fetchOptions: {
      headers: await headers(),
      throw: true,
    },
  });

  if (!session?.user) {
    redirect("/login");
  }

  return (
    <div>
      <h1>Home</h1>
      <p>Welcome {session.user.name}</p>
      <HomeOverview session={session} />
    </div>
  );
}
