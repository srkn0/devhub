"use client";

import { DhListSkeleton, EmptyState, Tag } from "@devhub/ui/components/dh-atoms";
import { DhButton, DhIconButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { DhInput } from "@devhub/ui/components/dh-input";
import { DhModal } from "@devhub/ui/components/dh-modal";
import { FilterChips } from "@devhub/ui/components/filter-chips";
import { Icon } from "@devhub/ui/components/icon";
import { PageHeader } from "@devhub/ui/components/page-header";
import { PhasePill } from "@devhub/ui/components/phase-pill";
import { relTime } from "@devhub/ui/lib/time";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";
import { NoActiveEnv } from "@/components/no-active-env";
import { onActivateKey } from "@/lib/a11y";
import { href } from "@/lib/href";
import { slugify } from "@/lib/slug";
import { trpc } from "@/utils/trpc";

type PhaseFilter = "All" | "Ready" | "Provisioning" | "Failed";
const PHASE_OPTIONS: readonly PhaseFilter[] = ["All", "Ready", "Provisioning", "Failed"] as const;

export default function WorkspacesClient() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { data: session, isPending: sessionPending } = authClient.useSession();
  const activeOrgId = session?.session?.activeOrganizationId;

  const workspaceListKey = trpc.workspace.list.queryKey();
  const invalidateList = () => queryClient.invalidateQueries({ queryKey: workspaceListKey });

  const workspaces = useQuery({
    ...trpc.workspace.list.queryOptions(),
    enabled: !!activeOrgId,
    refetchInterval: (q) => {
      const data = q.state.data as { phase: string }[] | undefined;
      return data?.some((w) => w.phase === "Provisioning") ? 5000 : 30000;
    },
  });

  const createMutation = useMutation(
    trpc.workspace.create.mutationOptions({
      onSuccess: () => {
        invalidateList();
        setNewOpen(false);
        resetForm();
        toast.success("Workspace creating…");
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const deleteMutation = useMutation(
    trpc.workspace.delete.mutationOptions({
      onSuccess: (_, vars) => {
        invalidateList();
        setConfirmDelete(null);
        toast.success(`Deleted ${vars.name}`);
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const [newOpen, setNewOpen] = useState(false);
  const [q, setQ] = useState("");
  const [phaseFilter, setPhaseFilter] = useState<PhaseFilter>("All");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  type RepoRow = { id: string; url: string };
  const newRepoRow = (): RepoRow => ({ id: crypto.randomUUID(), url: "" });

  // Create form state
  const [name, setName] = useState("");
  const [repos, setRepos] = useState<RepoRow[]>([newRepoRow()]);
  const [sshKey, setSshKey] = useState("");
  function resetForm() {
    setName("");
    setRepos([newRepoRow()]);
    setSshKey("");
  }
  function submitCreate() {
    if (!name) return;
    createMutation.mutate({
      name,
      repos: repos.map((r) => r.url.trim()).filter((r) => r.length > 0),
      sshKey: sshKey.trim() || undefined,
    });
  }

  const filtered = useMemo(() => {
    const data = workspaces.data ?? [];
    return data.filter((w) => {
      if (q && !w.name.toLowerCase().includes(q.toLowerCase()) && !w.repos.some((r) => r.includes(q))) {
        return false;
      }
      if (phaseFilter !== "All" && w.phase !== phaseFilter) return false;
      return true;
    });
  }, [workspaces.data, q, phaseFilter]);

  const counts = useMemo(() => {
    const data = workspaces.data ?? [];
    return {
      All: data.length,
      Ready: data.filter((w) => w.phase === "Ready").length,
      Provisioning: data.filter((w) => w.phase === "Provisioning").length,
      Failed: data.filter((w) => w.phase === "Failed").length,
    } as Record<PhaseFilter, number>;
  }, [workspaces.data]);

  if (sessionPending) {
    return <DhListSkeleton count={4} />;
  }
  if (!activeOrgId) {
    return (
      <NoActiveEnv
        icon="workspace"
        body="Workspaces live inside an environment. Switch to one in the sidebar, or create your own."
      />
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <PageHeader
        title="Workspaces"
        subtitle="Cloud IDEs with your repos cloned and ready."
        actions={
          <DhButton variant="primary" icon="plus" onClick={() => setNewOpen(true)}>
            New workspace
          </DhButton>
        }
      />

      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
        <DhInput
          value={q}
          onChange={setQ}
          placeholder="Search by name or repo…"
          prefix={<Icon name="search" size={14} />}
          containerStyle={{ flex: 1, maxWidth: 360 }}
        />
        <FilterChips options={PHASE_OPTIONS} value={phaseFilter} onChange={setPhaseFilter} counts={counts} />
      </div>

      {workspaces.isLoading ? (
        <DhCard padding={32}>
          <EmptyState icon="workspace" title="Loading…" />
        </DhCard>
      ) : filtered.length === 0 ? (
        <DhCard padding={36}>
          <EmptyState
            icon="workspace"
            title="No workspaces"
            body="Spin up a code-server IDE with your repos pre-cloned."
            action={
              <DhButton variant="primary" icon="plus" onClick={() => setNewOpen(true)}>
                New workspace
              </DhButton>
            }
          />
        </DhCard>
      ) : (
        <DhCard padding={0}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr style={{ background: "var(--bg-sunken)", borderBottom: "1px solid var(--border)" }}>
                {["Name", "Repos", "Phase", "URL", "Created", ""].map((h, i) => (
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
              {filtered.map((w) => (
                <tr
                  key={w.name}
                  className="dh-row-hover"
                  style={{ borderBottom: "1px solid var(--border)", cursor: "pointer" }}
                  role="button"
                  tabIndex={0}
                  onClick={() => router.push(href.workspace(w.name))}
                  onKeyDown={onActivateKey(() => router.push(href.workspace(w.name)))}
                >
                  <td style={{ padding: "12px 14px", fontWeight: 600 }}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 9 }}>
                      <Icon name="workspace" size={14} color="var(--accent)" />
                      <span style={{ fontFamily: "var(--font-mono)" }}>{w.name}</span>
                    </span>
                  </td>
                  <td style={{ padding: "12px 14px" }}>
                    {w.repos.length === 0 ? (
                      <span style={{ fontSize: 12, color: "var(--fg-subtle)" }}>—</span>
                    ) : (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                        {w.repos.slice(0, 2).map((r) => (
                          <span
                            key={r}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 4,
                              fontSize: 11.5,
                              color: "var(--fg-muted)",
                              padding: "2px 7px",
                              border: "1px solid var(--border)",
                              background: "var(--bg-sunken)",
                              borderRadius: 4,
                              fontFamily: "var(--font-mono)",
                            }}
                          >
                            <Icon name="github" size={10} />
                            {r.replace("https://github.com/", "").replace("github.com/", "")}
                          </span>
                        ))}
                        {w.repos.length > 2 && <Tag size="sm">+{w.repos.length - 2}</Tag>}
                      </div>
                    )}
                  </td>
                  <td style={{ padding: "12px 14px" }}>
                    <PhasePill phase={w.phase} size="sm" showDot />
                  </td>
                  <td style={{ padding: "12px 14px" }}>
                    {w.url ? (
                      <a
                        href={w.url}
                        target="_blank"
                        rel="noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        style={{ fontSize: 12, color: "var(--accent)", textDecoration: "underline" }}
                      >
                        open
                      </a>
                    ) : (
                      <span style={{ fontSize: 12, color: "var(--fg-subtle)" }}>—</span>
                    )}
                  </td>
                  <td style={{ padding: "12px 14px", fontSize: 12, color: "var(--fg-muted)" }}>
                    {relTime(w.createdAt)}
                  </td>
                  <td style={{ padding: "8px 14px" }} onClick={(e) => e.stopPropagation()}>
                    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
                      <DhIconButton
                        name="trash"
                        title="Delete"
                        size="sm"
                        onClick={() => setConfirmDelete(w.name)}
                      />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </DhCard>
      )}

      {/* New-workspace modal */}
      <DhModal
        open={newOpen}
        onClose={() => {
          setNewOpen(false);
          resetForm();
        }}
        title="New workspace"
        width={520}
        footer={
          <>
            <DhButton
              onClick={() => {
                setNewOpen(false);
                resetForm();
              }}
            >
              Cancel
            </DhButton>
            <DhButton variant="primary" icon="plus" disabled={!name || createMutation.isPending} onClick={submitCreate}>
              {createMutation.isPending ? "Creating…" : "Create workspace"}
            </DhButton>
          </>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <FormField label="Name" hint="URL-safe slug. Also used as the IDE URL prefix.">
            <DhInput
              value={name}
              onChange={(v) => setName(slugify(v))}
              placeholder="my-dev"
              mono
              autoFocus
            />
          </FormField>
          <FormField label="Repositories" hint="Cloned on workspace start. SSH or HTTPS URLs.">
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {repos.map((r) => (
                <div key={r.id} style={{ display: "flex", gap: 6 }}>
                  <DhInput
                    value={r.url}
                    onChange={(v) => setRepos((rs) => rs.map((x) => (x.id === r.id ? { ...x, url: v } : x)))}
                    placeholder="github.com/your/repo"
                    mono
                    prefix={<Icon name="github" size={13} />}
                    containerStyle={{ flex: 1 }}
                  />
                  {repos.length > 1 && (
                    <DhIconButton name="trash" onClick={() => setRepos((rs) => rs.filter((x) => x.id !== r.id))} />
                  )}
                </div>
              ))}
              <DhButton size="sm" icon="plus" variant="ghost" onClick={() => setRepos((rs) => [...rs, newRepoRow()])} style={{ alignSelf: "flex-start" }}>
                Add repository
              </DhButton>
            </div>
          </FormField>
          <FormField label="SSH key (optional)" hint="For private repos. Stored as a Kubernetes secret, never displayed back in plaintext.">
            <textarea
              value={sshKey}
              onChange={(e) => setSshKey(e.target.value)}
              placeholder="-----BEGIN OPENSSH PRIVATE KEY-----…"
              rows={4}
              // Password managers (1Password, LastPass, Chrome autofill) will
              // happily offer to save a private key as a "password" if we
              // don't opt out. spellCheck off prevents the key blob from
              // being scraped by an OS-level spellchecker.
              autoComplete="off"
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              data-1p-ignore
              data-lpignore="true"
              style={{
                width: "100%",
                padding: 10,
                border: "1px solid var(--border)",
                borderRadius: 6,
                background: "var(--bg-elev)",
                color: "var(--fg)",
                fontFamily: "var(--font-mono)",
                fontSize: 12,
                resize: "vertical",
                outline: "none",
              }}
            />
          </FormField>
        </div>
      </DhModal>

      {/* Delete confirm */}
      <DhModal
        open={!!confirmDelete}
        onClose={() => setConfirmDelete(null)}
        title="Delete workspace?"
        width={420}
        footer={
          <>
            <DhButton onClick={() => setConfirmDelete(null)}>Cancel</DhButton>
            <DhButton
              variant="danger"
              icon="trash"
              onClick={() => confirmDelete && deleteMutation.mutate({ name: confirmDelete })}
              disabled={deleteMutation.isPending}
            >
              {deleteMutation.isPending ? "Deleting…" : "Delete"}
            </DhButton>
          </>
        }
      >
        <p style={{ margin: 0, fontSize: 13, color: "var(--fg-muted)", lineHeight: 1.5 }}>
          Permanently delete <strong style={{ color: "var(--fg)", fontFamily: "var(--font-mono)" }}>{confirmDelete}</strong>{" "}
          and all data in its 20 Gi volume. This can&rsquo;t be undone.
        </p>
      </DhModal>
    </div>
  );
}

function FormField({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <label style={{ fontSize: 12.5, fontWeight: 600, color: "var(--fg)" }}>{label}</label>
      {hint && <span style={{ fontSize: 11.5, color: "var(--fg-subtle)" }}>{hint}</span>}
      {children}
    </div>
  );
}
