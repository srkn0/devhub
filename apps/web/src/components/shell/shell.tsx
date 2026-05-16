"use client";

import { useIsNarrow } from "@devhub/ui/hooks/use-media-query";
import { useQuery } from "@tanstack/react-query";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useState } from "react";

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
  const isNarrow = useIsNarrow();
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Close the drawer whenever the route changes.
  useEffect(() => {
    setDrawerOpen(false);
  }, [pathname]);

  const isBare = BARE_ROUTES.some((r) => pathname === r || pathname.startsWith(`${r}/`));

  if (isBare || !session?.user) {
    return <>{children}</>;
  }

  const sidebarVisible = !isNarrow || drawerOpen;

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
      <div style={{ display: "flex", flex: 1, minHeight: 0, position: "relative" }}>
        {sidebarVisible && (
          <>
            {isNarrow && (
              <div
                onClick={() => setDrawerOpen(false)}
                style={{
                  position: "fixed",
                  inset: 0,
                  background: "rgba(0,0,0,0.45)",
                  backdropFilter: "blur(2px)",
                  zIndex: 40,
                  animation: "dh-fade-in 140ms ease-out",
                }}
              />
            )}
            <div
              style={
                isNarrow
                  ? {
                      position: "fixed",
                      top: 0,
                      bottom: 0,
                      left: 0,
                      zIndex: 50,
                      boxShadow: "var(--shadow-3)",
                    }
                  : undefined
              }
            >
              <Sidebar onNavigate={() => setDrawerOpen(false)} />
            </div>
          </>
        )}

        <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
          <Topbar
            activeEnvName={activeEnvName}
            isNarrow={isNarrow}
            onToggleSidebar={() => setDrawerOpen((v) => !v)}
          />
          <main
            style={{
              flex: 1,
              overflow: "auto",
              padding: isNarrow ? "18px 16px 32px" : "26px 30px 40px",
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
