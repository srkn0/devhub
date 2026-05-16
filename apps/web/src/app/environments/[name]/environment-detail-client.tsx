"use client";

import { Avatar, EmptyState, SectionHeader, Tag } from "@devhub/ui/components/dh-atoms";
import { DhButton, DhIconButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { DhInput } from "@devhub/ui/components/dh-input";
import { DhModal } from "@devhub/ui/components/dh-modal";
import { Icon } from "@devhub/ui/components/icon";
import { PhasePill } from "@devhub/ui/components/phase-pill";
import { relTime } from "@devhub/ui/lib/time";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";
import { href } from "@/lib/href";
import { trpc } from "@/utils/trpc";

export default function EnvironmentDetailClient({ name }: { name: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data: session, refetch: refetchSession } = authClient.useSession();
  const activeOrgId = session?.session?.activeOrganizationId;
  const currentUserId = session?.user?.id;

  const envs = useQuery(trpc.environment.list.queryOptions());
  const env = envs.data?.find((e) => e.name === name);
  const invalidateAfterMembership = () => {
    queryClient.invalidateQueries({ queryKey: trpc.environment.listMembers.queryKey({ name }) });
    queryClient.invalidateQueries({ queryKey: trpc.environment.list.queryKey() });
  };

  const status = useQuery({
    ...trpc.environment.getStatus.queryOptions({ name }),
    enabled: !!env,
  });
  const members = useQuery({
    ...trpc.environment.listMembers.queryOptions({ name }),
    enabled: !!env,
  });
  const instances = useQuery({
    ...trpc.appInstance.list.queryOptions(),
    enabled: !!env && env.orgId === activeOrgId,
  });
  const workspaces = useQuery({
    ...trpc.workspace.list.queryOptions(),
    enabled: !!env && env.orgId === activeOrgId,
  });

  const addMutation = useMutation(
    trpc.environment.addMember.mutationOptions({
      onSuccess: () => {
        invalidateAfterMembership();
        setAddEmail("");
        toast.success("Member added");
      },
      onError: (err) => toast.error(err.message),
    }),
  );
  const removeMutation = useMutation(
    trpc.environment.removeMember.mutationOptions({
      onSuccess: () => {
        invalidateAfterMembership();
        toast.success("Member removed");
      },
      onError: (err) => toast.error(err.message),
    }),
  );
  const leaveMutation = useMutation(
    trpc.environment.leaveEnvironment.mutationOptions({
      onSuccess: () => {
        toast.success(`Left ${name}`);
        router.push("/environments");
      },
      onError: (err) => toast.error(err.message),
    }),
  );
  const deleteMutation = useMutation(
    trpc.environment.delete.mutationOptions({
      onSuccess: () => {
        toast.success(`Deleted ${name}`);
        router.push("/environments");
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const [addEmail, setAddEmail] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function setActive() {
    if (!env?.orgId) return;
    try {
      await authClient.organization.setActive({ organizationId: env.orgId, organizationSlug: env.name });
      await refetchSession();
      queryClient.invalidateQueries({ queryKey: trpc.environment.list.queryKey() });
      toast.success(`Switched to ${env.name}`);
    } catch {
      toast.error("Failed to switch");
    }
  }

  if (envs.isLoading) {
    return (
      <DhCard padding={32}>
        <EmptyState icon="layers" title="Loading…" />
      </DhCard>
    );
  }
  if (!env) {
    return (
      <DhCard padding={32}>
        <EmptyState
          icon="layers"
          title="Environment not found"
          body="You may not be a member of this environment."
          action={
            <Link href="/environments" style={{ textDecoration: "none" }}>
              <DhButton>Back</DhButton>
            </Link>
          }
        />
      </DhCard>
    );
  }

  const isActive = env.orgId === activeOrgId;
  const isManager = env.myRole === "owner" || env.myRole === "admin";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <DhCard padding={0} style={{ overflow: "hidden" }}>
        <div style={{ padding: "22px 24px", display: "flex", alignItems: "flex-start", gap: 16 }}>
          <div
            style={{
              width: 56,
              height: 56,
              borderRadius: 13,
              flexShrink: 0,
              background: "var(--accent-soft)",
              color: "var(--accent)",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Icon name="layers" size={26} />
          </div>
          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 7 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <h1 style={{ margin: 0, fontSize: 22, fontWeight: 600, letterSpacing: "-0.02em" }}>{env.name}</h1>
              <PhasePill phase={env.phase} showDot />
              <Tag size="sm" color={env.myRole === "owner" ? "accent" : undefined}>
                you are {env.myRole}
              </Tag>
              {isActive && (
                <Tag size="sm" color="accent">
                  active
                </Tag>
              )}
            </div>
            <div style={{ fontSize: 12.5, color: "var(--fg-muted)", display: "flex", gap: 10, flexWrap: "wrap" }}>
              <span style={{ fontFamily: "var(--font-mono)" }}>{env.namespaceName || "—"}</span>
              <span>·</span>
              <span>
                {env.memberCount} {env.memberCount === 1 ? "member" : "members"}
              </span>
              <span>·</span>
              <span>Created {relTime(env.createdAt)}</span>
            </div>
          </div>
          <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
            {!isActive && (
              <DhButton variant="primary" icon="shuffle" onClick={setActive}>
                Set active
              </DhButton>
            )}
            {env.myRole !== "owner" && (
              <DhButton onClick={() => leaveMutation.mutate({ name })} disabled={leaveMutation.isPending}>
                Leave
              </DhButton>
            )}
            {env.myRole === "owner" && (
              <DhIconButton name="trash" title="Delete" onClick={() => setConfirmDelete(true)} />
            )}
          </div>
        </div>
      </DhCard>

      <div className="dh-2col">
        {/* Members */}
        <DhCard padding={16}>
          <SectionHeader title="Members" eyebrow={`${members.data?.length ?? 0} total`} dense />
          {isManager && (
            <form
              style={{ display: "flex", gap: 8, marginBottom: 12 }}
              onSubmit={(e) => {
                e.preventDefault();
                if (addEmail) addMutation.mutate({ name, email: addEmail });
              }}
            >
              <DhInput
                type="email"
                value={addEmail}
                onChange={setAddEmail}
                placeholder="user@example.com"
                containerStyle={{ flex: 1 }}
              />
              <DhButton type="submit" variant="primary" icon="plus" disabled={addMutation.isPending || !addEmail}>
                {addMutation.isPending ? "Adding…" : "Add"}
              </DhButton>
            </form>
          )}
          {members.isLoading ? (
            <div style={{ fontSize: 12.5, color: "var(--fg-subtle)" }}>Loading…</div>
          ) : (members.data?.length ?? 0) === 0 ? (
            <div style={{ fontSize: 12.5, color: "var(--fg-subtle)" }}>No members yet.</div>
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
                      background: "var(--bg-sunken)",
                      border: "1px solid var(--border)",
                      borderRadius: 6,
                    }}
                  >
                    <Avatar name={m.name || m.email} size={26} />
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
                    {!isMe && isManager && m.role !== "owner" && (
                      <DhIconButton
                        name="trash"
                        size="sm"
                        title="Remove"
                        onClick={() => removeMutation.mutate({ name, memberId: m.memberId })}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </DhCard>

        {/* Contents */}
        <DhCard padding={16}>
          <SectionHeader title="Contents" eyebrow={isActive ? "Running here" : "Switch active to view"} dense />
          {!isActive ? (
            <div style={{ fontSize: 12.5, color: "var(--fg-subtle)" }}>
              Set this environment active to see its instances and workspaces.
            </div>
          ) : instances.isLoading || workspaces.isLoading ? (
            <div style={{ fontSize: 12.5, color: "var(--fg-subtle)" }}>Loading…</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {(instances.data ?? []).map((i) => (
                <Link
                  key={"i-" + i.name}
                  href={href.appInstance(i.name)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 9,
                    padding: "8px 10px",
                    borderRadius: 6,
                    background: "var(--bg-sunken)",
                    border: "1px solid var(--border)",
                    textDecoration: "none",
                  }}
                >
                  <Icon name="server" size={13} color="var(--fg-subtle)" />
                  <span style={{ flex: 1, fontFamily: "var(--font-mono)", fontSize: 12.5, color: "var(--fg)" }}>
                    {i.name}
                  </span>
                  <PhasePill phase={i.phase} size="sm" showDot />
                </Link>
              ))}
              {(workspaces.data ?? []).map((w) => (
                <Link
                  key={"w-" + w.name}
                  href={href.workspace(w.name)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 9,
                    padding: "8px 10px",
                    borderRadius: 6,
                    background: "var(--bg-sunken)",
                    border: "1px solid var(--border)",
                    textDecoration: "none",
                  }}
                >
                  <Icon name="workspace" size={13} color="var(--fg-subtle)" />
                  <span style={{ flex: 1, fontFamily: "var(--font-mono)", fontSize: 12.5, color: "var(--fg)" }}>
                    {w.name}
                  </span>
                  <PhasePill phase={w.phase} size="sm" showDot />
                </Link>
              ))}
              {(instances.data?.length ?? 0) + (workspaces.data?.length ?? 0) === 0 && (
                <div style={{ fontSize: 12.5, color: "var(--fg-subtle)" }}>Nothing here yet.</div>
              )}
            </div>
          )}
        </DhCard>
      </div>

      {/* Conditions (if any) */}
      {(status.data?.conditions?.length ?? 0) > 0 && (
        <DhCard padding={16}>
          <SectionHeader title="Conditions" eyebrow="Operator status" dense />
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {status.data?.conditions.map((c, i) => (
              <div key={i} style={{ fontSize: 12, color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}>
                <strong style={{ color: "var(--fg)" }}>{c.type}</strong> {c.status}
              </div>
            ))}
          </div>
        </DhCard>
      )}

      <DhModal
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Delete environment?"
        width={460}
        footer={
          <>
            <DhButton onClick={() => setConfirmDelete(false)}>Cancel</DhButton>
            <DhButton
              variant="danger"
              icon="trash"
              disabled={deleteMutation.isPending}
              onClick={() => deleteMutation.mutate({ name })}
            >
              {deleteMutation.isPending ? "Deleting…" : "Delete"}
            </DhButton>
          </>
        }
      >
        <p style={{ margin: 0, fontSize: 13, color: "var(--fg-muted)", lineHeight: 1.5 }}>
          Delete <strong style={{ color: "var(--fg)", fontFamily: "var(--font-mono)" }}>{name}</strong>?
          This destroys the namespace and every resource inside it. Can&rsquo;t be undone.
        </p>
      </DhModal>
    </div>
  );
}
