"use client";

import { Icon } from "@devhub/ui/components/icon";
import { Avatar } from "@devhub/ui/components/dh-atoms";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";

export function UserMenu({ user }: { user: { name: string; email: string } }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const router = useRouter();

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  async function signOut() {
    setOpen(false);
    try {
      await authClient.signOut();
      toast.success("Signed out");
      router.replace("/login");
      router.refresh();
    } catch {
      toast.error("Sign out failed");
    }
  }

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "4px 6px 4px 4px",
          borderRadius: "var(--r-2)",
          background: "transparent",
          border: 0,
          cursor: "pointer",
        }}
        onMouseEnter={(e) => (e.currentTarget.style.background = "var(--bg-hover)")}
        onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
      >
        <Avatar name={user.name} size={26} />
        <span style={{ fontSize: 12.5, fontWeight: 500 }}>{user.name.split(" ")[0]}</span>
        <Icon name="chevronDown" size={12} color="var(--fg-subtle)" />
      </button>
      {open && (
        <div
          style={{
            position: "absolute",
            top: "calc(100% + 4px)",
            right: 0,
            width: 240,
            background: "var(--bg-elev)",
            border: "1px solid var(--border)",
            borderRadius: "var(--r-3)",
            boxShadow: "var(--shadow-3)",
            zIndex: 100,
            animation: "dh-fade-in 140ms",
          }}
        >
          <div style={{ padding: "12px 14px", borderBottom: "1px solid var(--border)" }}>
            <div style={{ fontSize: 13, fontWeight: 600 }}>{user.name}</div>
            <div style={{ fontSize: 11.5, color: "var(--fg-subtle)", marginTop: 2 }}>{user.email}</div>
          </div>
          <div style={{ padding: 4 }}>
            <Link
              href="/settings"
              onClick={() => setOpen(false)}
              style={menuItemStyle}
              onMouseEnter={menuHoverIn}
              onMouseLeave={menuHoverOut}
            >
              <Icon name="user" size={14} /> Account settings
            </Link>
            <button type="button" onClick={signOut} style={menuItemStyle} onMouseEnter={menuHoverIn} onMouseLeave={menuHoverOut}>
              <Icon name="arrowRight" size={14} /> Sign out
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const menuItemStyle: React.CSSProperties = {
  width: "100%",
  display: "flex",
  alignItems: "center",
  gap: 9,
  padding: "8px 10px",
  borderRadius: 6,
  fontSize: 12.5,
  color: "var(--fg-muted)",
  textAlign: "left",
  background: "transparent",
  border: 0,
  cursor: "pointer",
  textDecoration: "none",
};
function menuHoverIn(e: React.MouseEvent<HTMLElement>) {
  e.currentTarget.style.background = "var(--bg-hover)";
  e.currentTarget.style.color = "var(--fg)";
}
function menuHoverOut(e: React.MouseEvent<HTMLElement>) {
  e.currentTarget.style.background = "transparent";
  e.currentTarget.style.color = "var(--fg-muted)";
}
