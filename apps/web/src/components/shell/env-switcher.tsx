"use client";

import { Icon } from "@devhub/ui/components/icon";
import { PHASE_META } from "@devhub/ui/components/phase-pill";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";
import { trpc } from "@/utils/trpc";

export function EnvSwitcher() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const { data: session, refetch: refetchSession } = authClient.useSession();
  const activeOrgId = session?.session?.activeOrganizationId;
  const { data: envs, refetch: refetchEnvs } = useQuery(trpc.environment.list.queryOptions());

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  const active = envs?.find((e) => e.orgId === activeOrgId);

  async function switchTo(orgId: string, name: string) {
    setOpen(false);
    try {
      await authClient.organization.setActive({ organizationId: orgId, organizationSlug: name });
      await refetchSession();
      refetchEnvs();
      toast.success(`Switched to ${name}`);
    } catch {
      toast.error("Failed to switch environment");
    }
  }

  if (!envs || envs.length === 0) {
    return (
      <Link
        href="/onboarding"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "8px 10px",
          borderRadius: "var(--r-2)",
          background: "var(--bg-elev)",
          border: "1px dashed var(--border)",
          fontSize: 12.5,
          color: "var(--fg-muted)",
          textDecoration: "none",
        }}
      >
        <Icon name="plus" size={13} /> New environment
      </Link>
    );
  }

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          gap: 10,
          padding: "8px 10px",
          borderRadius: "var(--r-2)",
          background: "var(--bg-elev)",
          border: "1px solid var(--border)",
          textAlign: "left",
          cursor: "pointer",
        }}
      >
        <span
          style={{
            width: 22,
            height: 22,
            borderRadius: 5,
            background: "var(--accent-soft)",
            color: "var(--accent)",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            flexShrink: 0,
            fontSize: 11,
            fontWeight: 700,
            letterSpacing: "-0.02em",
          }}
        >
          {(active?.name || "??").slice(0, 2).toUpperCase()}
        </span>
        <span style={{ display: "flex", flexDirection: "column", gap: 1, minWidth: 0, flex: 1 }}>
          <span
            style={{
              fontSize: 13,
              fontWeight: 600,
              letterSpacing: "-0.01em",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {active?.name ?? "no active env"}
          </span>
          <span style={{ fontSize: 10.5, color: "var(--fg-subtle)", fontFamily: "var(--font-mono)" }}>
            {active?.namespaceName || "—"}
          </span>
        </span>
        <Icon name="chevronUpDown" size={14} color="var(--fg-subtle)" />
      </button>

      {open && (
        <div
          style={{
            position: "absolute",
            top: "calc(100% + 4px)",
            left: 0,
            right: 0,
            background: "var(--bg-elev)",
            border: "1px solid var(--border)",
            borderRadius: "var(--r-3)",
            boxShadow: "var(--shadow-3)",
            zIndex: 50,
            padding: 4,
            animation: "dh-fade-in 140ms ease-out",
          }}
        >
          <div
            style={{
              padding: "8px 10px 6px",
              fontSize: 10.5,
              color: "var(--fg-subtle)",
              textTransform: "uppercase",
              letterSpacing: "0.08em",
              fontWeight: 600,
            }}
          >
            Environments
          </div>
          {envs.map((env) => {
            const isActive = env.orgId === activeOrgId;
            const phaseColor =
              (PHASE_META as Record<string, { color: string }>)[env.phase]?.color || "var(--fg-subtle)";
            return (
              <button
                key={env.name}
                type="button"
                onClick={() => env.orgId && switchTo(env.orgId, env.name)}
                style={{
                  width: "100%",
                  display: "flex",
                  alignItems: "center",
                  gap: 9,
                  padding: "8px 10px",
                  borderRadius: 6,
                  textAlign: "left",
                  background: isActive ? "var(--bg-active)" : "transparent",
                  border: 0,
                  cursor: "pointer",
                }}
                onMouseEnter={(e) => {
                  if (!isActive) e.currentTarget.style.background = "var(--bg-hover)";
                }}
                onMouseLeave={(e) => {
                  if (!isActive) e.currentTarget.style.background = "transparent";
                }}
              >
                <span style={{ width: 8, height: 8, borderRadius: 999, background: phaseColor, flexShrink: 0 }} />
                <span style={{ display: "flex", flexDirection: "column", gap: 1, flex: 1, minWidth: 0 }}>
                  <span style={{ fontSize: 13, fontWeight: 500 }}>{env.name}</span>
                  <span style={{ fontSize: 10.5, color: "var(--fg-subtle)" }}>
                    {env.memberCount} {env.memberCount === 1 ? "member" : "members"} · {env.myRole}
                  </span>
                </span>
                {isActive && <Icon name="check" size={14} color="var(--accent)" />}
              </button>
            );
          })}
          <div style={{ height: 1, background: "var(--border)", margin: "6px 4px" }} />
          <Link
            href="/environments"
            onClick={() => setOpen(false)}
            style={{
              width: "100%",
              display: "flex",
              alignItems: "center",
              gap: 8,
              padding: "8px 10px",
              fontSize: 12.5,
              color: "var(--fg-muted)",
              borderRadius: 6,
              textDecoration: "none",
            }}
          >
            <Icon name="plus" size={13} /> Manage environments
          </Link>
        </div>
      )}
    </div>
  );
}
