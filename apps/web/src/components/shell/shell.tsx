"use client";

import { useQuery } from "@tanstack/react-query";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

import { authClient } from "@/lib/auth-client";
import { trpc } from "@/utils/trpc";

import { CmdK } from "./cmdk";
import { Sidebar } from "./sidebar";
import { Topbar } from "./topbar";

// Routes rendered without the app shell.
const BARE_ROUTES = ["/login"];

export function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname() || "/";
  const { data: session } = authClient.useSession();
  const activeOrgId = session?.session?.activeOrganizationId;
  const { data: envs } = useQuery({
    ...trpc.environment.list.queryOptions(),
    enabled: !!session?.user,
  });
  const activeEnvName = envs?.find((e) => e.orgId === activeOrgId)?.name ?? null;

  const isBare = BARE_ROUTES.some((r) => pathname === r || pathname.startsWith(`${r}/`));

  if (isBare || !session?.user) {
    return <>{children}</>;
  }

  return (
    <div
      style={{
        position: "relative",
        width: "100%",
        height: "100vh",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        background: "var(--bg)",
        color: "var(--fg)",
      }}
    >
      <div style={{ display: "flex", flex: 1, minHeight: 0 }}>
        <Sidebar />
        <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
          <Topbar activeEnvName={activeEnvName} />
          <main
            style={{
              flex: 1,
              overflow: "auto",
              padding: "26px 30px 40px",
              background: "var(--bg)",
              minHeight: 0,
            }}
          >
            {children}
          </main>
        </div>
      </div>
      <CmdK />
    </div>
  );
}
