"use client";

import { DhButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { DhInput } from "@devhub/ui/components/dh-input";
import { PageHeader } from "@devhub/ui/components/page-header";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";
import { trpc } from "@/utils/trpc";

export default function AdminUsersClient() {
  const queryClient = useQueryClient();
  const { data: session } = authClient.useSession();
  const selfId = session?.user?.id;

  const [search, setSearch] = useState("");
  const usersQuery = useQuery(
    trpc.admin.users.list.queryOptions({ limit: 100, offset: 0, search: search || undefined }),
  );
  const invalidate = () => queryClient.invalidateQueries({ queryKey: trpc.admin.users.list.queryKey() });

  const setRoleMutation = useMutation(
    trpc.admin.users.setRole.mutationOptions({
      onSuccess: () => {
        invalidate();
        toast.success("Role updated");
      },
      onError: (err) => toast.error(err.message),
    }),
  );
  const setBanMutation = useMutation(
    trpc.admin.users.setBan.mutationOptions({
      onSuccess: (_d, vars) => {
        invalidate();
        toast.success(vars.banned ? "User banned" : "User unbanned");
      },
      onError: (err) => toast.error(err.message),
    }),
  );
  const deleteMutation = useMutation(
    trpc.admin.users.delete.mutationOptions({
      onSuccess: () => {
        invalidate();
        toast.success("User deleted");
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18, maxWidth: 1080, margin: "0 auto" }}>
      <PageHeader title="Users" subtitle="Platform-wide user management." />

      <DhCard padding={0}>
        <div style={{ padding: "12px 14px", borderBottom: "1px solid var(--border)" }}>
          <DhInput
            type="search"
            value={search}
            onChange={setSearch}
            placeholder="Search by name or email…"
          />
        </div>

        {usersQuery.isLoading ? (
          <div style={{ padding: 16, fontSize: 12, color: "var(--fg-subtle)" }}>Loading users…</div>
        ) : (usersQuery.data?.items.length ?? 0) === 0 ? (
          <div style={{ padding: 16, fontSize: 12, color: "var(--fg-subtle)" }}>No users.</div>
        ) : (
          <div>
            {usersQuery.data?.items.map((u) => {
              const isSelf = u.id === selfId;
              const isBanned = !!u.banned;
              return (
                // Row gets an accent-tinted background + left border on
                // hover so the whole strip reads as a single clickable
                // entity. The Link inside the name cell does the actual
                // navigation; action controls (select, ban, delete) keep
                // working because they sit on top.
                <div
                  key={u.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 12,
                    padding: "10px 14px",
                    borderBottom: "1px solid var(--border)",
                    borderLeft: "2px solid transparent",
                    transition: "background 120ms ease, border-left-color 120ms ease",
                  }}
                  onMouseEnter={(e) => {
                    e.currentTarget.style.background = "var(--bg-hover)";
                    e.currentTarget.style.borderLeftColor = "var(--accent)";
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = "";
                    e.currentTarget.style.borderLeftColor = "transparent";
                  }}
                >
                  <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                    <Link
                      href={`/admin/users/${u.id}`}
                      style={{ fontSize: 13, fontWeight: 500, color: "var(--fg)", textDecoration: "none" }}
                    >
                      {u.name || "(no name)"}{" "}
                      <span style={{ color: "var(--fg-subtle)", fontWeight: 400 }}>· {u.email}</span>
                    </Link>
                    <span style={{ fontSize: 11.5, color: "var(--fg-subtle)" }}>
                      {u._count.members} env memberships · joined{" "}
                      {new Date(u.createdAt).toISOString().slice(0, 10)}
                      {isBanned && u.banReason ? ` · banned: ${u.banReason}` : ""}
                    </span>
                  </div>

                  <select
                    value={u.role ?? "user"}
                    onChange={(e) =>
                      setRoleMutation.mutate({
                        userId: u.id,
                        role: e.target.value as "admin" | "user",
                      })
                    }
                    // Disable for the current user — the API rejects
                    // self-role-change anyway; this just makes the no-op
                    // obvious before they click.
                    disabled={setRoleMutation.isPending || isSelf}
                    title={isSelf ? "Ask another admin to change your role" : undefined}
                    style={{
                      height: 30,
                      padding: "0 8px",
                      fontSize: 12,
                      background: "var(--bg-elev)",
                      border: "1px solid var(--border)",
                      borderRadius: "var(--r-2)",
                      color: "var(--fg)",
                      cursor: isSelf ? "not-allowed" : undefined,
                      opacity: isSelf ? 0.5 : 1,
                    }}
                  >
                    <option value="user">User</option>
                    <option value="admin">Admin</option>
                  </select>

                  {!isSelf && (
                    <>
                      <DhButton
                        size="sm"
                        variant={isBanned ? "default" : "danger"}
                        onClick={() => {
                          if (isBanned) {
                            setBanMutation.mutate({ userId: u.id, banned: false });
                          } else {
                            const reason = window.prompt("Ban reason (optional):") ?? undefined;
                            setBanMutation.mutate({ userId: u.id, banned: true, reason });
                          }
                        }}
                      >
                        {isBanned ? "Unban" : "Ban"}
                      </DhButton>
                      <DhButton
                        size="sm"
                        variant="danger"
                        onClick={() => {
                          if (window.confirm(`Delete ${u.email}? Cascade removes sessions + audit links.`)) {
                            deleteMutation.mutate({ userId: u.id });
                          }
                        }}
                      >
                        Delete
                      </DhButton>
                    </>
                  )}
                </div>
              );
            })}
            <div style={{ padding: "8px 14px", fontSize: 11.5, color: "var(--fg-subtle)" }}>
              Showing {usersQuery.data?.items.length ?? 0} of {usersQuery.data?.total ?? 0}
            </div>
          </div>
        )}
      </DhCard>
    </div>
  );
}
