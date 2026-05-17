"use client";

import { Icon, type IconName } from "@devhub/ui/components/icon";
import { DevhubMark } from "@devhub/ui/components/dh-atoms";
import { useQuery } from "@tanstack/react-query";
import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { authClient } from "@/lib/auth-client";
import { getActiveOrgId, isAdmin } from "@/lib/session";
import { trpc } from "@/utils/trpc";

import { EnvSwitcher } from "./env-switcher";

interface NavItem {
  id: string;
  href: Route;
  label: string;
  icon: IconName;
  count?: number;
  match: (path: string) => boolean;
}

export function Sidebar({ onNavigate }: { onNavigate?: () => void } = {}) {
  const pathname = usePathname() || "/";
  const { data: session } = authClient.useSession();
  const admin = isAdmin(session);
  const activeOrgId = getActiveOrgId(session);

  const envs = useQuery(trpc.environment.list.queryOptions());
  const instances = useQuery({
    ...trpc.appInstance.list.queryOptions(),
    enabled: !!activeOrgId,
  });
  const workspaces = useQuery({
    ...trpc.workspace.list.queryOptions(),
    enabled: !!activeOrgId,
  });

  const items: NavItem[] = [
    { id: "dashboard", href: "/", label: "Dashboard", icon: "dashboard", match: (p) => p === "/" },
    {
      id: "instances",
      href: "/app-instances",
      label: "App instances",
      icon: "server",
      count: instances.data?.length,
      match: (p) => p.startsWith("/app-instances") || p.startsWith("/instances"),
    },
    {
      id: "workspaces",
      href: "/workspaces",
      label: "Workspaces",
      icon: "workspace",
      count: workspaces.data?.length,
      match: (p) => p.startsWith("/workspaces"),
    },
    {
      id: "templates",
      href: "/templates",
      label: "Templates",
      icon: "template",
      match: (p) => p.startsWith("/templates"),
    },
    {
      id: "environments",
      href: "/environments",
      label: "Environments",
      icon: "layers",
      count: envs.data?.length,
      match: (p) => p.startsWith("/environments"),
    },
  ];
  if (admin) {
    items.push({
      id: "admin",
      href: "/admin",
      label: "Admin",
      icon: "settings",
      match: (p) => p.startsWith("/admin"),
    });
    items.push({
      id: "audit",
      href: "/audit",
      label: "Audit log",
      icon: "list",
      match: (p) => p.startsWith("/audit"),
    });
  }

  return (
    <aside
      style={{
        width: 232,
        flexShrink: 0,
        height: "100%",
        borderRight: "1px solid var(--border)",
        background: "var(--bg-sunken)",
        display: "flex",
        flexDirection: "column",
        padding: "16px 12px 12px",
      }}
    >
      {/* logo */}
      <div style={{ display: "flex", alignItems: "center", gap: 9, padding: "0 4px 14px" }}>
        <DevhubMark size={26} />
        <span style={{ fontSize: 15.5, fontWeight: 600, letterSpacing: "-0.015em" }}>devhub</span>
      </div>

      {/* env switcher */}
      {session?.user && <EnvSwitcher />}

      <nav style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 2 }}>
        {items.map((it) => {
          const active = it.match(pathname);
          return (
            <Link
              key={it.id}
              href={it.href}
              onClick={() => onNavigate?.()}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: "8px 10px",
                borderRadius: "var(--r-2)",
                fontSize: 13.5,
                fontWeight: active ? 600 : 500,
                color: active ? "var(--fg)" : "var(--fg-muted)",
                background: active ? "var(--bg-elev)" : "transparent",
                border: active ? "1px solid var(--border)" : "1px solid transparent",
                boxShadow: active ? "var(--shadow-1)" : "none",
                textDecoration: "none",
                transition: "background 100ms ease, color 100ms ease",
              }}
              onMouseEnter={(e) => {
                if (!active) e.currentTarget.style.background = "var(--bg-hover)";
              }}
              onMouseLeave={(e) => {
                if (!active) e.currentTarget.style.background = "transparent";
              }}
            >
              <Icon name={it.icon} size={16} color={active ? "var(--accent)" : undefined} />
              <span style={{ flex: 1 }}>{it.label}</span>
              {it.count != null && (
                <span
                  style={{
                    fontSize: 11,
                    padding: "0 6px",
                    height: 18,
                    lineHeight: "18px",
                    background: active ? "var(--bg-sunken)" : "transparent",
                    color: "var(--fg-subtle)",
                    borderRadius: 999,
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  {it.count}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      <div style={{ flex: 1 }} />

      {/* footer: cluster status + docs */}
      <div
        style={{
          borderTop: "1px solid var(--border)",
          padding: "12px 4px 4px",
          display: "flex",
          flexDirection: "column",
          gap: 8,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            fontSize: 11.5,
            color: "var(--fg-muted)",
          }}
        >
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: 999,
              background: "var(--status-ready)",
              animation: "dh-pulse-soft 2s ease-in-out infinite",
            }}
          />
          <span>Cluster healthy</span>
        </div>
      </div>
    </aside>
  );
}
