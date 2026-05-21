"use client";

import { Icon, type IconName } from "@devhub/ui/components/icon";
import { Kbd } from "@devhub/ui/components/dh-atoms";
import { useModalA11y } from "@devhub/ui/hooks/use-modal-a11y";
import { useQuery } from "@tanstack/react-query";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";

import { href as appHref } from "@/lib/href";
import { trpc } from "@/utils/trpc";

interface CmdItem {
  id: string;
  section: string;
  label: string;
  icon: IconName;
  detail?: string;
  mono?: boolean;
  href?: Route;
}

// Stable ids shared between the input's aria-activedescendant and the
// rendered option elements so the active-descendant link resolves.
const LISTBOX_ID = "cmdk-results";
const optionId = (itemId: string) => `cmdk-opt-${itemId}`;

export function CmdK() {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const router = useRouter();
  const panelRef = useRef<HTMLDivElement>(null);

  // Focus trap, focus restoration and body scroll lock. Initial focus is
  // skipped because the search <input> already carries `autoFocus`.
  useModalA11y(panelRef, open, true);

  const instances = useQuery({ ...trpc.appInstance.list.queryOptions(), enabled: open });
  const workspaces = useQuery({ ...trpc.workspace.list.queryOptions(), enabled: open });
  const templates = useQuery({ ...trpc.appTemplate.list.queryOptions(), enabled: open });

  // Open/close hooks
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener("dh-open-cmdk", onOpen);
    return () => window.removeEventListener("dh-open-cmdk", onOpen);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      } else if (e.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    setQ("");
    setIdx(0);
  }, [open]);

  const items: CmdItem[] = useMemo(() => {
    const out: CmdItem[] = [];
    out.push({ id: "a-deploy", section: "Actions", label: "Deploy new app instance", icon: "plus", href: "/app-instances/new" });
    out.push({ id: "a-ws", section: "Actions", label: "New workspace", icon: "workspace", href: "/workspaces" });
    out.push({ id: "a-switch", section: "Actions", label: "Switch environment", icon: "shuffle", href: "/environments" });

    out.push({ id: "n-dash", section: "Navigate", label: "Dashboard", icon: "dashboard", href: "/" });
    out.push({ id: "n-inst", section: "Navigate", label: "App instances", icon: "server", href: "/app-instances" });
    out.push({ id: "n-ws", section: "Navigate", label: "Workspaces", icon: "workspace", href: "/workspaces" });
    out.push({ id: "n-tpl", section: "Navigate", label: "Templates", icon: "template", href: "/templates" });
    out.push({ id: "n-env", section: "Navigate", label: "Environments", icon: "layers", href: "/environments" });

    instances.data?.forEach((i) =>
      out.push({
        id: "i-" + i.name,
        section: "Instances",
        label: i.name,
        icon: "server",
        detail: i.templateRef,
        mono: true,
        href: appHref.appInstance(i.name),
      }),
    );
    workspaces.data?.forEach((w) =>
      out.push({
        id: "w-" + w.name,
        section: "Workspaces",
        label: w.name,
        icon: "workspace",
        detail: w.repos[0]?.replace("github.com/", "") + (w.repos.length > 1 ? ` +${w.repos.length - 1}` : ""),
        href: appHref.workspace(w.name),
      }),
    );
    templates.data?.slice(0, 12).forEach((t) =>
      out.push({
        id: "t-" + t.name,
        section: "Templates",
        label: t.displayName,
        icon: "template",
        detail: t.name,
        mono: true,
        href: appHref.template(t.name),
      }),
    );

    return out;
  }, [instances.data, workspaces.data, templates.data]);

  const filtered = useMemo(() => {
    if (!q.trim()) return items;
    const needle = q.toLowerCase();
    return items.filter(
      (it) => (it.label + " " + it.section + " " + (it.detail || "")).toLowerCase().includes(needle),
    );
  }, [items, q]);

  const grouped = useMemo(() => {
    const map: Record<string, CmdItem[]> = {};
    filtered.forEach((it) => {
      map[it.section] = map[it.section] || [];
      map[it.section].push(it);
    });
    return map;
  }, [filtered]);
  const sections = Object.keys(grouped);

  function activate(item?: CmdItem) {
    if (!item?.href) return;
    setOpen(false);
    router.push(item.href);
  }

  if (!open) return null;

  return (
    <div
      onClick={() => setOpen(false)}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(8,12,28,0.55)",
        backdropFilter: "blur(3px)",
        zIndex: 200,
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-start",
        paddingTop: "12vh",
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 580,
          maxWidth: "92%",
          background: "var(--bg-elev)",
          border: "1px solid var(--border)",
          borderRadius: "var(--r-4)",
          boxShadow: "var(--shadow-3)",
          display: "flex",
          flexDirection: "column",
          maxHeight: "65vh",
          animation: "dh-fade-in 160ms ease-out",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 14px", borderBottom: "1px solid var(--border)" }}>
          <Icon name="search" size={16} color="var(--fg-subtle)" />
          <input
            autoFocus
            // combobox semantics: the input owns the results listbox and the
            // arrow-key selection. aria-activedescendant points at the active
            // row's id so a screen reader announces it without moving DOM focus.
            role="combobox"
            aria-label="Search instances, workspaces, templates, and actions"
            aria-expanded
            aria-controls={LISTBOX_ID}
            aria-activedescendant={filtered[idx] ? optionId(filtered[idx].id) : undefined}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") setOpen(false);
              else if (e.key === "ArrowDown") {
                e.preventDefault();
                setIdx((i) => Math.min(filtered.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIdx((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter") {
                activate(filtered[idx]);
              }
            }}
            placeholder="Search instances, workspaces, templates, actions…"
            style={{ border: 0, outline: 0, background: "transparent", fontSize: 15, flex: 1, color: "var(--fg)" }}
          />
          <Kbd>esc</Kbd>
        </div>
        <div id={LISTBOX_ID} role="listbox" aria-label="Results" style={{ overflow: "auto", padding: 6 }}>
          {sections.length === 0 && (
            <div style={{ padding: 32, textAlign: "center", color: "var(--fg-subtle)", fontSize: 13 }}>No matches</div>
          )}
          {sections.map((s) => (
            // role="group" keeps each section a labelled subgroup of the listbox
            // so the section heading is announced with its options.
            <div key={s} role="group" aria-label={s} style={{ padding: "4px 0" }}>
              <div
                style={{
                  padding: "6px 12px 4px",
                  fontSize: 10.5,
                  fontWeight: 600,
                  color: "var(--fg-subtle)",
                  textTransform: "uppercase",
                  letterSpacing: "0.08em",
                }}
              >
                {s}
              </div>
              {grouped[s].map((it) => {
                const globalIdx = filtered.indexOf(it);
                const active = globalIdx === idx;
                return (
                  <button
                    key={it.id}
                    id={optionId(it.id)}
                    role="option"
                    aria-selected={active}
                    type="button"
                    onClick={() => activate(it)}
                    onMouseEnter={() => setIdx(globalIdx)}
                    style={{
                      width: "100%",
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      padding: "8px 12px",
                      borderRadius: 6,
                      background: active ? "var(--accent-soft)" : "transparent",
                      color: active ? "var(--accent)" : "var(--fg)",
                      textAlign: "left",
                      border: 0,
                      cursor: "pointer",
                    }}
                  >
                    <Icon name={it.icon} size={15} />
                    <span style={{ flex: 1, fontSize: 13.5, fontWeight: active ? 500 : 400 }}>{it.label}</span>
                    {it.detail && (
                      <span
                        style={{
                          fontSize: 11.5,
                          color: active ? "var(--accent)" : "var(--fg-subtle)",
                          fontFamily: it.mono ? "var(--font-mono)" : undefined,
                        }}
                      >
                        {it.detail}
                      </span>
                    )}
                    {active && <Icon name="arrowRight" size={13} />}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 14,
            padding: "8px 14px",
            borderTop: "1px solid var(--border)",
            background: "var(--bg-sunken)",
            fontSize: 11,
            color: "var(--fg-muted)",
          }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd> to navigate
          </span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <Kbd>↵</Kbd> to select
          </span>
          <div style={{ flex: 1 }} />
          <span>
            {filtered.length} {filtered.length === 1 ? "result" : "results"}
          </span>
        </div>
      </div>
    </div>
  );
}
