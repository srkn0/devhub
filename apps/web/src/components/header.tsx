"use client";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Zap } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";
import { trpc } from "@/utils/trpc";
import { ModeToggle } from "./mode-toggle";
import UserMenu from "./user-menu";

function OrgSwitcher() {
  const [open, setOpen] = useState(false);
  const { data: session, refetch: refetchSession } = authClient.useSession();
  const activeOrgId = session?.session?.activeOrganizationId;

  const { data: envs, refetch: refetchEnvs } = useQuery(trpc.environment.list.queryOptions());
  const activeEnv = envs?.find((e) => e.orgId === activeOrgId);

  async function switchTo(orgId: string, name: string, slug: string | null) {
    setOpen(false);
    try {
      await authClient.organization.setActive({ organizationId: orgId, organizationSlug: slug ?? undefined });
      await refetchSession();
      refetchEnvs();
      toast.success(`Switched to ${name}`);
    } catch {
      toast.error("Failed to switch environment");
    }
  }

  if (!envs?.length) return null;

  return (
    <div className="relative">
      <button
        className="flex items-center gap-1 rounded px-2 py-1 text-sm hover:bg-muted"
        onClick={() => setOpen((v) => !v)}
      >
        <Zap className="h-3 w-3 text-primary" />
        <span className="font-mono">{activeEnv?.name ?? "no active env"}</span>
        <ChevronDown className="h-3 w-3 text-muted-foreground" />
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute left-0 top-full z-20 mt-1 w-52 rounded border bg-background shadow-md">
            {envs.map((env) => (
              <button
                key={env.name}
                className={`flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-muted ${
                  env.orgId === activeOrgId ? "font-medium text-primary" : ""
                }`}
                onClick={() => env.orgId && switchTo(env.orgId, env.name, env.name)}
              >
                <span className="font-mono">{env.name}</span>
                {env.orgId === activeOrgId && (
                  <span className="text-xs text-muted-foreground">active</span>
                )}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export default function Header() {
  const { data: session } = authClient.useSession();

  const isAdmin = (session?.user as { role?: string } | undefined)?.role === "admin";

  const links = [
    { to: "/", label: "Home" },
    ...(session?.user ? [{ to: "/environments", label: "Environments" }] : []),
    ...(session?.user ? [{ to: "/app-instances", label: "Instances" }] : []),
    ...(session?.user ? [{ to: "/workspaces", label: "Workspaces" }] : []),
    ...(isAdmin ? [{ to: "/templates", label: "Templates" }] : []),
  ];

  return (
    <div>
      <div className="flex flex-row items-center justify-between px-2 py-1">
        <nav className="flex items-center gap-4 text-lg">
          {links.map(({ to, label }) => {
            return (
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              <Link key={to} href={to as any}>
                {label}
              </Link>
            );
          })}
          {session?.user && <OrgSwitcher />}
        </nav>
        <div className="flex items-center gap-2">
          <ModeToggle />
          <UserMenu />
        </div>
      </div>
      <hr />
    </div>
  );
}
