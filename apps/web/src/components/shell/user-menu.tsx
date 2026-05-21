"use client";

import { Icon } from "@devhub/ui/components/icon";
import { Avatar } from "@devhub/ui/components/dh-atoms";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";

export function UserMenu({ user }: { user: { name: string; email: string } }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const router = useRouter();

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  // On open, move focus to the first menu item so keyboard users land inside
  // the menu; arrow keys then walk the items (handled by handleMenuKeyDown).
  useEffect(() => {
    if (!open) return;
    menuItems(menuRef.current)[0]?.focus();
  }, [open]);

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

  function close() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  // Arrow-key roving focus over the menu items, plus Escape to close. Items
  // are queried fresh each keystroke so the count stays correct.
  function handleMenuKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") {
      return;
    }
    e.preventDefault();
    const items = menuItems(menuRef.current);
    if (items.length === 0) return;
    const current = items.indexOf(document.activeElement as HTMLElement);
    let next = current;
    if (e.key === "ArrowDown") next = current < items.length - 1 ? current + 1 : 0;
    else if (e.key === "ArrowUp") next = current > 0 ? current - 1 : items.length - 1;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    items[next]?.focus();
  }

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button
        ref={triggerRef}
        type="button"
        className="dh-row-hover"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            setOpen(true);
          }
        }}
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
      >
        <Avatar name={user.name} size={26} />
        <span style={{ fontSize: 12.5, fontWeight: 500 }}>{user.name.split(" ")[0]}</span>
        <Icon name="chevronDown" size={12} color="var(--fg-subtle)" />
      </button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label="Account menu"
          onKeyDown={handleMenuKeyDown}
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
              role="menuitem"
              onClick={() => setOpen(false)}
              className="dh-menu-item"
              style={menuItemStyle}
            >
              <Icon name="user" size={14} /> Account settings
            </Link>
            <button
              type="button"
              role="menuitem"
              onClick={signOut}
              className="dh-menu-item"
              style={menuItemStyle}
            >
              <Icon name="arrowRight" size={14} /> Sign out
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// The focusable menu items inside the popup — anything carrying role="menuitem".
function menuItems(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLElement>('[role="menuitem"]'));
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

// `.dh-menu-item` lives in the per-app CSS — see apps/web/src/index.css.
// It picks up the menu-item hover treatment (background tint + accent fg
// shift) on :hover AND :focus-visible so keyboard tab-through highlights
// the same way mouse hover does.
