"use client";

import { Avatar, EmptyState, Tag } from "@devhub/ui/components/dh-atoms";
import { DhButton, DhIconButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { DhInput } from "@devhub/ui/components/dh-input";
import { DhModal } from "@devhub/ui/components/dh-modal";
import { Icon } from "@devhub/ui/components/icon";
import { PageHeader } from "@devhub/ui/components/page-header";
import { PhasePill } from "@devhub/ui/components/phase-pill";
import { relTime } from "@devhub/ui/lib/time";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { Fragment, useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";
import { onActivateKey } from "@/lib/a11y";
import { href } from "@/lib/href";
import { slugify } from "@/lib/slug";
import { trpc } from "@/utils/trpc";

export default function EnvironmentsClient() {
  const queryClient = useQueryClient();
  const { data: session } = authClient.useSession();
  const activeOrgId = session?.session?.activeOrganizationId;

  const environments = useQuery(trpc.environment.list.queryOptions());
  const invalidateList = () =>
    queryClient.invalidateQueries({ queryKey: trpc.environment.list.queryKey() });

  const createMutation = useMutation(
    trpc.environment.create.mutationOptions({
      onSuccess: () => {
        invalidateList();
        setNewOpen(false);
        setNewName("");
        toast.success("Environment creating…");
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const deleteMutation = useMutation(
    trpc.environment.delete.mutationOptions({
      onSuccess: (_, vars) => {
        invalidateList();
        setConfirmDelete(null);
        if (expandedEnv === vars.name) setExpandedEnv(null);
        toast.success(`Deleted ${vars.name}`);
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const [newOpen, setNewOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [expandedEnv, setExpandedEnv] = useState<string | null>(null);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <PageHeader
        title="Environments"
        subtitle="Isolated namespaces you own or share with your team."
        actions={
          <DhButton variant="primary" icon="plus" onClick={() => setNewOpen(true)}>
            New environment
          </DhButton>
        }
      />

      {environments.isLoading ? (
        <DhCard padding={32}>
          <EmptyState icon="layers" title="Loading…" />
        </DhCard>
      ) : (environments.data?.length ?? 0) === 0 ? (
        <DhCard padding={36}>
          <EmptyState
            icon="layers"
            title="No environments yet"
            body="An environment is your own Kubernetes namespace, with team members you invite."
            action={
              <DhButton variant="primary" icon="plus" onClick={() => setNewOpen(true)}>
                Create your first environment
              </DhButton>
            }
          />
        </DhCard>
      ) : (
        <DhCard padding={0}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr style={{ background: "var(--bg-sunken)", borderBottom: "1px solid var(--border)" }}>
                <th style={{ width: 32 }} />
                {["Name", "Your role", "Namespace", "Phase", "Members", "Created", ""].map((h, i) => (
                  <th
                    key={i}
                    style={{
                      textAlign: "left",
                      padding: "10px 14px",
                      fontSize: 11,
                      fontWeight: 600,
                      color: "var(--fg-subtle)",
                      textTransform: "uppercase",
                      letterSpacing: "0.06em",
                    }}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {environments.data?.map((env) => {
                const expanded = expandedEnv === env.name;
                const isActive = env.orgId != null && env.orgId === activeOrgId;
                const isManager = env.myRole === "owner" || env.myRole === "admin";
                return (
                  <Fragment key={env.name}>
                    <tr
                      // dh-row-hover handles the :hover background swap; skip
                      // it on the active row (which already paints itself
                      // accent-soft and would otherwise flicker on mouseover).
                      className={isActive ? undefined : "dh-row-hover"}
                      role="button"
                      tabIndex={0}
                      onClick={() => setExpandedEnv(expanded ? null : env.name)}
                      onKeyDown={onActivateKey(() => setExpandedEnv(expanded ? null : env.name))}
                      style={{
                        borderBottom: "1px solid var(--border)",
                        cursor: "pointer",
                        background: isActive ? "var(--accent-soft)" : undefined,
                      }}
                    >
                      <td style={{ padding: "12px 14px", color: "var(--fg-subtle)" }}>
                        <Icon name={expanded ? "chevronDown" : "chevronRight"} size={12} />
                      </td>
                      <td style={{ padding: "12px 14px", fontWeight: 600 }}>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 9 }}>
                          <span style={{ fontFamily: "var(--font-mono)" }}>{env.name}</span>
                          {isActive && (
                            <Tag size="sm" color="accent">
                              active
                            </Tag>
                          )}
                        </span>
                      </td>
                      <td style={{ padding: "12px 14px" }}>
                        <Tag size="sm" color={env.myRole === "owner" ? "accent" : undefined}>
                          {env.myRole}
                        </Tag>
                      </td>
                      <td style={{ padding: "12px 14px", fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--fg-muted)" }}>
                        {env.namespaceName || "—"}
                      </td>
                      <td style={{ padding: "12px 14px" }}>
                        <PhasePill phase={env.phase} size="sm" showDot />
                      </td>
                      <td style={{ padding: "12px 14px", color: "var(--fg-muted)", fontVariantNumeric: "tabular-nums" }}>
                        {env.memberCount}
                      </td>
                      <td style={{ padding: "12px 14px", fontSize: 12, color: "var(--fg-muted)" }}>
                        {relTime(env.createdAt)}
                      </td>
                      <td style={{ padding: "8px 14px" }} onClick={(e) => e.stopPropagation()}>
                        <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                          <Link
                            href={href.environment(env.name)}
                            style={{ textDecoration: "none" }}
                          >
                            <DhButton size="sm" iconRight="arrowRight">
                              Manage
                            </DhButton>
                          </Link>
                          {env.myRole === "owner" && (
                            <DhIconButton
                              name="trash"
                              title="Delete"
                              size="sm"
                              onClick={() => setConfirmDelete(env.name)}
                            />
                          )}
                        </div>
                      </td>
                    </tr>
                    {expanded && (
                      <tr style={{ borderBottom: "1px solid var(--border)" }}>
                        <td colSpan={8} style={{ padding: 0, background: "var(--bg-sunken)" }}>
                          <MemberPanel envName={env.name} isManager={isManager} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </DhCard>
      )}

      <DhModal
        open={newOpen}
        onClose={() => {
          setNewOpen(false);
          setNewName("");
        }}
        title="New environment"
        width={460}
        footer={
          <>
            <DhButton
              onClick={() => {
                setNewOpen(false);
                setNewName("");
              }}
            >
              Cancel
            </DhButton>
            <DhButton
              variant="primary"
              icon="plus"
              disabled={!newName || createMutation.isPending}
              onClick={() => createMutation.mutate({ name: newName })}
            >
              {createMutation.isPending ? "Creating…" : "Create"}
            </DhButton>
          </>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <label style={{ fontSize: 12.5, fontWeight: 600, color: "var(--fg)" }}>Name</label>
          <span style={{ fontSize: 11.5, color: "var(--fg-subtle)" }}>
            Lowercase letters, digits, and hyphens. Also the Kubernetes namespace suffix.
          </span>
          <DhInput
            value={newName}
            onChange={(v) => setNewName(slugify(v))}
            placeholder="my-env"
            mono
            autoFocus
          />
        </div>
      </DhModal>

      <DhModal
        open={!!confirmDelete}
        onClose={() => setConfirmDelete(null)}
        title="Delete environment?"
        width={460}
        footer={
          <>
            <DhButton onClick={() => setConfirmDelete(null)}>Cancel</DhButton>
            <DhButton
              variant="danger"
              icon="trash"
              disabled={deleteMutation.isPending}
              onClick={() => confirmDelete && deleteMutation.mutate({ name: confirmDelete })}
            >
              {deleteMutation.isPending ? "Deleting…" : "Delete"}
            </DhButton>
          </>
        }
      >
        <p style={{ margin: 0, fontSize: 13, color: "var(--fg-muted)", lineHeight: 1.5 }}>
          Delete <strong style={{ color: "var(--fg)", fontFamily: "var(--font-mono)" }}>{confirmDelete}</strong>?
          This destroys the namespace, every workspace and instance in it, and every membership. It can&rsquo;t be undone.
        </p>
      </DhModal>
    </div>
  );
}

/* ─── Inline member panel ─── */

function MemberPanel({ envName, isManager }: { envName: string; isManager: boolean }) {
  const queryClient = useQueryClient();
  const { data: session } = authClient.useSession();
  const currentUserId = session?.user?.id;

  const members = useQuery(trpc.environment.listMembers.queryOptions({ name: envName }));
  const invalidateMembers = () =>
    queryClient.invalidateQueries({ queryKey: trpc.environment.listMembers.queryKey({ name: envName }) });

  const addMutation = useMutation(
    trpc.environment.addMember.mutationOptions({
      onSuccess: () => {
        invalidateMembers();
        setAddEmail("");
        setShowAdd(false);
        toast.success("Member added");
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const removeMutation = useMutation(
    trpc.environment.removeMember.mutationOptions({
      onSuccess: () => {
        invalidateMembers();
        toast.success("Member removed");
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const leaveMutation = useMutation(
    trpc.environment.leaveEnvironment.mutationOptions({
      onSuccess: () => {
        invalidateMembers();
        toast.success(`Left ${envName}`);
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const [addEmail, setAddEmail] = useState("");
  const [addRole, setAddRole] = useState<"owner" | "admin" | "member">("member");
  const [showAdd, setShowAdd] = useState(false);

  return (
    <div style={{ padding: "14px 16px", display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span
          style={{
            fontSize: 11,
            color: "var(--fg-subtle)",
            fontWeight: 600,
            textTransform: "uppercase",
            letterSpacing: "0.08em",
          }}
        >
          Members
        </span>
        {isManager && (
          <DhButton size="sm" variant="ghost" icon="plus" onClick={() => setShowAdd((v) => !v)}>
            Add member
          </DhButton>
        )}
      </div>

      {isManager && showAdd && (
        <form
          style={{ display: "flex", gap: 8 }}
          onSubmit={(e) => {
            e.preventDefault();
            addMutation.mutate({ name: envName, email: addEmail, role: addRole });
          }}
        >
          <DhInput
            type="email"
            placeholder="user@example.com"
            value={addEmail}
            onChange={setAddEmail}
            containerStyle={{ flex: 1 }}
            autoFocus
            required
          />
          <select
            value={addRole}
            onChange={(e) => setAddRole(e.target.value as "owner" | "admin" | "member")}
            style={{
              height: 32,
              padding: "0 10px",
              fontSize: 13,
              background: "var(--bg-elev)",
              border: "1px solid var(--border)",
              borderRadius: "var(--r-2)",
              color: "var(--fg)",
            }}
          >
            <option value="member">Member</option>
            <option value="admin">Admin</option>
            <option value="owner">Owner</option>
          </select>
          <DhButton type="submit" variant="primary" disabled={addMutation.isPending}>
            {addMutation.isPending ? "Adding…" : "Add"}
          </DhButton>
          <DhButton onClick={() => setShowAdd(false)}>Cancel</DhButton>
        </form>
      )}

      {members.isLoading ? (
        <div style={{ fontSize: 12, color: "var(--fg-subtle)" }}>Loading members…</div>
      ) : (members.data?.length ?? 0) === 0 ? (
        <div style={{ fontSize: 12, color: "var(--fg-subtle)" }}>No members yet.</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          {members.data?.map((m) => {
            const isMe = m.userId === currentUserId;
            return (
              <div
                key={m.memberId}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  padding: "8px 10px",
                  background: "var(--bg-elev)",
                  border: "1px solid var(--border)",
                  borderRadius: 6,
                }}
              >
                <Avatar name={m.name || m.email} size={24} />
                <div style={{ display: "flex", flexDirection: "column", gap: 1, flex: 1, minWidth: 0 }}>
                  <span style={{ fontSize: 13, fontWeight: 500 }}>
                    {m.name || m.email}
                    {isMe && <span style={{ marginLeft: 6, fontSize: 11, color: "var(--fg-subtle)" }}>(you)</span>}
                  </span>
                  <span style={{ fontSize: 11, color: "var(--fg-subtle)" }}>{m.email}</span>
                </div>
                <Tag size="sm" color={m.role === "owner" ? "accent" : undefined}>
                  {m.role}
                </Tag>
                {isMe && m.role !== "owner" && (
                  <DhButton
                    size="sm"
                    variant="ghost"
                    disabled={leaveMutation.isPending}
                    onClick={() => leaveMutation.mutate({ name: envName })}
                  >
                    Leave
                  </DhButton>
                )}
                {!isMe && isManager && m.role !== "owner" && (
                  <DhIconButton
                    name="trash"
                    size="sm"
                    title="Remove"
                    disabled={removeMutation.isPending}
                    onClick={() => removeMutation.mutate({ name: envName, memberId: m.memberId })}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
