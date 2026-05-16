"use client";

import { Code, EmptyState, SectionHeader, Tag } from "@devhub/ui/components/dh-atoms";
import { LogsViewer } from "@/components/logs-viewer";
import { DhButton, DhIconButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { DhInput } from "@devhub/ui/components/dh-input";
import { DhModal } from "@devhub/ui/components/dh-modal";
import { DhTabs } from "@devhub/ui/components/dh-tabs";
import { Icon } from "@devhub/ui/components/icon";
import { PhasePill } from "@devhub/ui/components/phase-pill";
import { CopyButton } from "@devhub/ui/components/copy-button";
import { relTime } from "@devhub/ui/lib/time";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { trpc } from "@/utils/trpc";

type Tab = "overview" | "events" | "logs";

export default function WorkspaceDetailClient({ name }: { name: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const invalidateGet = () =>
    queryClient.invalidateQueries({ queryKey: trpc.workspace.get.queryKey({ name }) });
  const ws = useQuery({
    ...trpc.workspace.get.queryOptions({ name }),
    refetchInterval: (q) => {
      const data = q.state.data as { phase: string } | undefined;
      return data?.phase === "Provisioning" ? 5000 : 30000;
    },
  });
  const [tab, setTab] = useState<Tab>("overview");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const restartMutation = useMutation(
    trpc.workspace.restart.mutationOptions({
      onSuccess: () => {
        toast.success(`Restart requested for ${name}`);
        invalidateGet();
      },
      onError: (err) => toast.error(err.message),
    }),
  );
  const deleteMutation = useMutation(
    trpc.workspace.delete.mutationOptions({
      onSuccess: () => {
        toast.success(`Deleted ${name}`);
        router.push("/workspaces");
      },
      onError: (err) => toast.error(err.message),
    }),
  );
  const updateMutation = useMutation(
    trpc.workspace.update.mutationOptions({
      onSuccess: () => {
        toast.success("Workspace updated");
        invalidateGet();
        setEditOpen(false);
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const [editOpen, setEditOpen] = useState(false);

  if (ws.isLoading) {
    return (
      <DhCard padding={32}>
        <EmptyState icon="workspace" title="Loading…" />
      </DhCard>
    );
  }
  if (ws.error || !ws.data) {
    return (
      <DhCard padding={32}>
        <EmptyState
          icon="workspace"
          title="Workspace not found"
          body="It might have been deleted or you don't have access."
          action={
            <Link href="/workspaces" style={{ textDecoration: "none" }}>
              <DhButton>Back to workspaces</DhButton>
            </Link>
          }
        />
      </DhCard>
    );
  }

  const w = ws.data;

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
            <Icon name="workspace" size={26} />
          </div>
          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 7 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <h1 style={{ margin: 0, fontSize: 22, fontWeight: 600, letterSpacing: "-0.02em" }}>{w.name}</h1>
              <PhasePill phase={w.phase} showDot />
              {w.ready && <Tag color="accent" icon="checkCircle">ready</Tag>}
            </div>
            <div style={{ fontSize: 12.5, color: "var(--fg-muted)", display: "flex", gap: 10, flexWrap: "wrap" }}>
              <span style={{ fontFamily: "var(--font-mono)" }}>{w.namespace}</span>
              <span>·</span>
              <span>Created {relTime(w.createdAt)}</span>
              {w.repos.length > 0 && (
                <>
                  <span>·</span>
                  <span>
                    {w.repos.length} {w.repos.length === 1 ? "repo" : "repos"}
                  </span>
                </>
              )}
            </div>
          </div>
          <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
            {w.url && (
              <a href={w.url} target="_blank" rel="noreferrer" style={{ textDecoration: "none" }}>
                <DhButton variant="primary" icon="external" disabled={!w.ready}>
                  Open IDE
                </DhButton>
              </a>
            )}
            <DhButton icon="edit" onClick={() => setEditOpen(true)}>
              Edit
            </DhButton>
            <DhButton icon="restart" onClick={() => restartMutation.mutate({ name })}>
              Restart
            </DhButton>
            <DhIconButton name="trash" title="Delete" onClick={() => setConfirmDelete(true)} />
          </div>
        </div>
        <DhTabs
          value={tab}
          onChange={(t) => setTab(t as Tab)}
          tabs={[
            { value: "overview", label: "Overview" },
            { value: "events", label: "Events" },
            { value: "logs", label: "Logs", icon: "terminal" },
          ]}
          style={{ padding: "0 24px" }}
        />
      </DhCard>

      {tab === "overview" && <OverviewTab ws={w} />}
      {tab === "events" && <EventsTab name={w.name} />}
      {tab === "logs" && <LogsTab name={w.name} />}

      <DhModal
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Delete workspace?"
        width={420}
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
          Permanently delete <strong style={{ color: "var(--fg)", fontFamily: "var(--font-mono)" }}>{name}</strong>{" "}
          and all data in its 20 Gi volume. This can&rsquo;t be undone.
        </p>
      </DhModal>

      <EditWorkspaceModal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        workspace={w}
        onSave={(input) => updateMutation.mutate({ name, ...input })}
        isSaving={updateMutation.isPending}
      />
    </div>
  );
}

function EditWorkspaceModal({
  open,
  onClose,
  workspace,
  onSave,
  isSaving,
}: {
  open: boolean;
  onClose: () => void;
  workspace: Workspace;
  onSave: (input: { repos?: string[]; sshKey?: string; cpu?: string; memory?: string }) => void;
  isSaving: boolean;
}) {
  const [repos, setRepos] = useState<string[]>(workspace.repos);
  const [sshKey, setSshKey] = useState<string>("");
  const [sshKeyTouched, setSshKeyTouched] = useState(false);

  // Reset form when the modal reopens with possibly-stale workspace data.
  useEffect(() => {
    if (open) {
      setRepos(workspace.repos);
      setSshKey("");
      setSshKeyTouched(false);
    }
  }, [open, workspace.repos]);

  function submit() {
    const payload: { repos?: string[]; sshKey?: string } = {
      repos: repos.map((r) => r.trim()).filter((r) => r.length > 0),
    };
    if (sshKeyTouched) payload.sshKey = sshKey.trim();
    onSave(payload);
  }

  return (
    <DhModal
      open={open}
      onClose={onClose}
      title="Edit workspace"
      width={540}
      footer={
        <>
          <DhButton onClick={onClose}>Cancel</DhButton>
          <DhButton variant="primary" icon="check" onClick={submit} disabled={isSaving}>
            {isSaving ? "Saving…" : "Save changes"}
          </DhButton>
        </>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <label style={{ fontSize: 12.5, fontWeight: 600 }}>Repositories</label>
          <span style={{ fontSize: 11.5, color: "var(--fg-subtle)" }}>
            Adding a repo clones it on next pod start. Removing leaves the clone in the workspace volume.
          </span>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {repos.map((r, i) => (
              <div key={i} style={{ display: "flex", gap: 6 }}>
                <DhInput
                  value={r}
                  onChange={(v) => setRepos((rs) => rs.map((x, j) => (j === i ? v : x)))}
                  placeholder="github.com/your/repo"
                  mono
                  containerStyle={{ flex: 1 }}
                />
                <DhIconButton name="trash" onClick={() => setRepos((rs) => rs.filter((_, j) => j !== i))} />
              </div>
            ))}
            <DhButton
              size="sm"
              variant="ghost"
              icon="plus"
              onClick={() => setRepos((rs) => [...rs, ""])}
              style={{ alignSelf: "flex-start" }}
            >
              Add repository
            </DhButton>
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <label style={{ fontSize: 12.5, fontWeight: 600 }}>SSH key</label>
          <span style={{ fontSize: 11.5, color: "var(--fg-subtle)" }}>
            {workspace.sshKey
              ? "An SSH key is configured. Paste a new key to replace it, or clear to remove."
              : "Paste an SSH private key to enable cloning private repos."}
          </span>
          <textarea
            value={sshKey}
            onChange={(e) => {
              setSshKey(e.target.value);
              setSshKeyTouched(true);
            }}
            rows={4}
            placeholder={workspace.sshKey ? "Leave blank to keep current key…" : "-----BEGIN OPENSSH PRIVATE KEY-----"}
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
        </div>
      </div>
    </DhModal>
  );
}

type Workspace = {
  name: string;
  namespace: string;
  repos: string[];
  sshKey: string;
  phase: string;
  ready: boolean;
  url: string;
  conditions: { type: string; status: string; reason?: string; message?: string }[];
  createdAt: string;
};

function OverviewTab({ ws }: { ws: Workspace }) {
  return (
    <div className="dh-2col">
      <DhCard padding={16}>
        <SectionHeader title="Open in browser" eyebrow="code-server" dense />
        {ws.url ? (
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <code
              style={{
                flex: 1,
                fontSize: 12,
                fontFamily: "var(--font-mono)",
                padding: "9px 12px",
                background: "var(--bg-sunken)",
                border: "1px solid var(--border)",
                borderRadius: 6,
                color: "var(--fg)",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {ws.url}
            </code>
            <CopyButton text={ws.url} />
            <a href={ws.url} target="_blank" rel="noreferrer" style={{ textDecoration: "none" }}>
              <DhButton icon="external">Open</DhButton>
            </a>
          </div>
        ) : (
          <span style={{ fontSize: 12, color: "var(--fg-subtle)" }}>URL not yet assigned…</span>
        )}

        <div style={{ marginTop: 22 }}>
          <SectionHeader
            title="Cloned repositories"
            eyebrow={`${ws.repos.length} ${ws.repos.length === 1 ? "repo" : "repos"}`}
            dense
          />
          {ws.repos.length === 0 ? (
            <div style={{ fontSize: 12.5, color: "var(--fg-subtle)" }}>No repos configured.</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
              {ws.repos.map((r) => (
                <div
                  key={r}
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
                  <Icon name="github" size={14} color="var(--fg-muted)" />
                  <code style={{ fontSize: 12, fontFamily: "var(--font-mono)", flex: 1 }}>{r}</code>
                  <CopyButton text={r} />
                </div>
              ))}
            </div>
          )}
        </div>

        {ws.conditions.length > 0 && (
          <div style={{ marginTop: 22 }}>
            <SectionHeader title="Conditions" eyebrow="Operator status" dense />
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {ws.conditions.map((c, i) => {
                const isFail = c.status === "False" && c.type === "Available";
                const color = isFail
                  ? "var(--status-failed)"
                  : c.status === "True"
                    ? "var(--status-ready)"
                    : "var(--fg-muted)";
                return (
                  <div key={i} style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
                    <Icon name={c.status === "True" ? "checkCircle" : "xCircle"} size={14} color={color} style={{ marginTop: 2 }} />
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                        {c.type} <span style={{ color, fontWeight: 500 }}>{c.status}</span>
                        {c.reason && <Code style={{ marginLeft: 6 }}>{c.reason}</Code>}
                      </div>
                      {c.message && (
                        <div style={{ fontSize: 12, color: "var(--fg-muted)", fontFamily: "var(--font-mono)", marginTop: 2 }}>{c.message}</div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </DhCard>

      <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        <DhCard padding={16}>
          <SectionHeader title="SSH key" eyebrow="~/.ssh/id_ed25519" dense />
          {ws.sshKey ? (
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span
                style={{
                  width: 26,
                  height: 26,
                  borderRadius: 999,
                  background: "var(--status-ready-bg)",
                  color: "var(--status-ready)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Icon name="checkCircle" size={13} />
              </span>
              <span style={{ fontSize: 12, color: "var(--fg-muted)" }}>Configured</span>
              <span style={{ flex: 1 }} />
            </div>
          ) : (
            <div style={{ fontSize: 12.5, color: "var(--fg-subtle)" }}>Not configured — public repos only.</div>
          )}
        </DhCard>

        <MetricsCard name={ws.name} />
      </div>
    </div>
  );
}

function MetricsCard({ name }: { name: string }) {
  const metrics = useQuery({
    ...trpc.workspace.metrics.queryOptions({ name }),
    refetchInterval: 15000,
  });

  if (metrics.isLoading) {
    return (
      <DhCard padding={16}>
        <SectionHeader title="Pod metrics" eyebrow="metrics-server" dense />
        <span style={{ fontSize: 12.5, color: "var(--fg-subtle)" }}>Loading…</span>
      </DhCard>
    );
  }
  if (!metrics.data) {
    return (
      <DhCard padding={16}>
        <SectionHeader title="Pod metrics" eyebrow="metrics-server" dense />
        <span style={{ fontSize: 12.5, color: "var(--fg-subtle)" }}>
          Metrics unavailable. Install metrics-server, or wait for the pod to start.
        </span>
      </DhCard>
    );
  }
  const m = metrics.data;
  return (
    <DhCard padding={16}>
      <SectionHeader title="Pod metrics" eyebrow={`${m.podCount} pod${m.podCount === 1 ? "" : "s"}`} dense />
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <Row label="CPU">{m.cpu}</Row>
        <Row label="Memory">{m.memory}</Row>
      </div>
    </DhCard>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5 }}>
      <span style={{ color: "var(--fg-subtle)" }}>{label}</span>
      <span style={{ color: "var(--fg)", fontFamily: "var(--font-mono)" }}>{children}</span>
    </div>
  );
}

function EventsTab({ name }: { name: string }) {
  const events = useQuery({
    ...trpc.workspace.events.queryOptions({ name }),
    refetchInterval: 8000,
  });
  return <EventsList isLoading={events.isLoading} events={events.data ?? []} />;
}

interface EventRow {
  type: string;
  reason: string;
  message: string;
  count: number;
  firstAt: string;
  lastAt: string;
  involvedKind: string;
  involvedName: string;
}

function EventsList({ isLoading, events }: { isLoading: boolean; events: EventRow[] }) {
  if (isLoading) {
    return (
      <DhCard padding={32}>
        <EmptyState icon="activity" title="Loading events…" />
      </DhCard>
    );
  }
  if (events.length === 0) {
    return (
      <DhCard padding={32}>
        <EmptyState icon="activity" title="No recent events" body="No Kubernetes events in the last cluster window." />
      </DhCard>
    );
  }
  return (
    <DhCard padding={0}>
      <div style={{ padding: "12px 16px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span style={{ fontSize: 12.5, fontWeight: 600 }}>{events.length} recent events</span>
        <span style={{ fontSize: 11, color: "var(--fg-subtle)" }}>refreshing every 8s</span>
      </div>
      <div>
        {events.map((e, i) => {
          const isWarn = e.type === "Warning";
          const color = isWarn ? "var(--status-failed)" : "var(--fg-muted)";
          const bg = isWarn ? "var(--status-failed-bg)" : "var(--bg-sunken)";
          return (
            <div
              key={i}
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: 12,
                padding: "12px 16px",
                borderTop: i === 0 ? "none" : "1px solid var(--border)",
                background: isWarn ? "color-mix(in oklch, var(--status-failed) 5%, transparent)" : "transparent",
              }}
            >
              <Tag size="sm" style={{ background: bg, color, border: "none", flexShrink: 0 }}>
                {e.type}
              </Tag>
              <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>{e.reason}</span>
                  <span style={{ fontSize: 11, color: "var(--fg-subtle)", fontFamily: "var(--font-mono)" }}>
                    {e.involvedKind}/{e.involvedName}
                  </span>
                  {e.count > 1 && (
                    <span style={{ fontSize: 11, color: "var(--fg-subtle)" }}>×{e.count}</span>
                  )}
                </div>
                <div style={{ fontSize: 12.5, color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}>{e.message}</div>
              </div>
              <span style={{ fontSize: 11, color: "var(--fg-subtle)", flexShrink: 0 }}>{relTime(e.lastAt)}</span>
            </div>
          );
        })}
      </div>
    </DhCard>
  );
}

function LogsTab({ name }: { name: string }) {
  return <LogsViewer kind="workspace" name={name} />;
}
