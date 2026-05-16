"use client";

import { Icon } from "@devhub/ui/components/icon";
import { DhIconButton } from "@devhub/ui/components/dh-button";
import { Kbd } from "@devhub/ui/components/dh-atoms";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTheme } from "next-themes";
import { useEffect, useState } from "react";

import { authClient } from "@/lib/auth-client";

import { UserMenu } from "./user-menu";

interface Crumb {
  label: string;
  href?: string;
}

function buildCrumbs(pathname: string, activeEnvName: string | null): Crumb[] {
  const home: Crumb = { label: activeEnvName ?? "Home", href: "/" };
  const parts = pathname.split("/").filter(Boolean);

  if (parts.length === 0) return [home];

  const top = parts[0];
  switch (top) {
    case "app-instances":
    case "instances":
      if (parts[1] === "new") return [home, { label: "App instances", href: "/app-instances" }, { label: "Deploy new" }];
      if (parts[1]) return [home, { label: "App instances", href: "/app-instances" }, { label: parts[1] }];
      return [home, { label: "App instances" }];
    case "workspaces":
      if (parts[1] === "new") return [home, { label: "Workspaces", href: "/workspaces" }, { label: "New" }];
      if (parts[1]) return [home, { label: "Workspaces", href: "/workspaces" }, { label: parts[1] }];
      return [home, { label: "Workspaces" }];
    case "templates":
      if (parts[1] === "new") return [{ label: "Catalog" }, { label: "Templates", href: "/templates" }, { label: "New" }];
      if (parts[1]) return [{ label: "Catalog" }, { label: "Templates", href: "/templates" }, { label: parts[1] }];
      return [{ label: "Catalog" }, { label: "Templates" }];
    case "environments":
      if (parts[1]) return [{ label: "Environments", href: "/environments" }, { label: parts[1] }];
      return [{ label: "Environments" }];
    case "onboarding":
      return [{ label: "Welcome" }];
    case "audit":
      return [{ label: "Audit log" }];
    case "settings":
      return [{ label: "Settings" }];
    case "login":
      return [{ label: "Sign in" }];
    default:
      return [home, { label: top }];
  }
}

export function Topbar({
  activeEnvName,
  isNarrow,
  onToggleSidebar,
}: {
  activeEnvName: string | null;
  isNarrow?: boolean;
  onToggleSidebar?: () => void;
}) {
  const pathname = usePathname() || "/";
  const { resolvedTheme, setTheme } = useTheme();
  const { data: session } = authClient.useSession();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const crumbs = buildCrumbs(pathname, activeEnvName);
  const onOpenCmdK = () => window.dispatchEvent(new CustomEvent("dh-open-cmdk"));

  return (
    <header
      style={{
        height: 56,
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        gap: 12,
        padding: isNarrow ? "0 12px" : "0 22px",
        borderBottom: "1px solid var(--border)",
        background: "var(--bg)",
      }}
    >
      {isNarrow && (
        <DhIconButton
          name="ellipsis"
          title="Open menu"
          onClick={onToggleSidebar}
          style={{ marginRight: 2 }}
        />
      )}
      <nav style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, minWidth: 0 }}>
        {crumbs.map((c, i) => {
          const isLast = i === crumbs.length - 1;
          const label = (
            <span
              style={{
                color: isLast ? "var(--fg)" : "var(--fg-muted)",
                fontWeight: isLast ? 600 : 500,
                letterSpacing: "-0.005em",
              }}
            >
              {c.label}
            </span>
          );
          return (
            <span key={i} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              {i > 0 && <Icon name="chevronRight" size={12} color="var(--fg-subtle)" />}
              {c.href && !isLast ? (
                <Link href={c.href as never} style={{ textDecoration: "none" }}>
                  {label}
                </Link>
              ) : (
                label
              )}
            </span>
          );
        })}
      </nav>

      <div style={{ flex: 1 }} />

      {isNarrow ? (
        <DhIconButton name="search" title="Search" onClick={onOpenCmdK} />
      ) : (
      <button
        type="button"
        onClick={onOpenCmdK}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 9,
          height: 34,
          padding: "0 10px 0 12px",
          background: "var(--bg-sunken)",
          border: "1px solid var(--border)",
          borderRadius: "var(--r-2)",
          color: "var(--fg-subtle)",
          fontSize: 12.5,
          minWidth: 280,
          cursor: "pointer",
        }}
        onMouseEnter={(e) => (e.currentTarget.style.borderColor = "var(--border-strong)")}
        onMouseLeave={(e) => (e.currentTarget.style.borderColor = "var(--border)")}
      >
        <Icon name="search" size={14} />
        <span style={{ flex: 1, textAlign: "left" }}>Search · jump to · deploy</span>
        <Kbd>⌘</Kbd>
        <Kbd>K</Kbd>
      </button>
      )}

      {!isNarrow && <DhIconButton name="bell" title="Notifications" />}
      {mounted && (
        <DhIconButton
          name={resolvedTheme === "dark" ? "sun" : "moon"}
          onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
          title="Toggle theme"
        />
      )}

      <div style={{ width: 1, height: 22, background: "var(--border)" }} />

      {session?.user ? (
        <UserMenu user={{ name: session.user.name ?? "User", email: session.user.email ?? "" }} />
      ) : (
        <Link
          href="/login"
          style={{ fontSize: 13, color: "var(--fg-muted)", padding: "4px 10px", textDecoration: "none" }}
        >
          Sign in
        </Link>
      )}
    </header>
  );
}
