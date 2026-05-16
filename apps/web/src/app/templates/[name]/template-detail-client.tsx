"use client";

import { Code, EmptyState, SectionHeader, Tag } from "@devhub/ui/components/dh-atoms";
import { DhButton, DhIconButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { DhInput } from "@devhub/ui/components/dh-input";
import { DhModal } from "@devhub/ui/components/dh-modal";
import { Icon } from "@devhub/ui/components/icon";
import { PhasePill } from "@devhub/ui/components/phase-pill";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { href } from "@/lib/href";
import { trpc } from "@/utils/trpc";

const SOURCE_ICON: Record<string, string> = {
  builtin: "cube",
  fields: "server",
  helm: "globe",
  manifest: "code",
};

export default function TemplateDetailClient({
  name,
  isAdmin,
  userId,
}: {
  name: string;
  isAdmin: boolean;
  userId: string;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const tpl = useQuery(trpc.appTemplate.get.queryOptions({ name }));
  const instances = useQuery(trpc.appInstance.list.queryOptions());

  const updateMutation = useMutation(
    trpc.appTemplate.update.mutationOptions({
      onSuccess: () => {
        toast.success("Template updated");
        queryClient.invalidateQueries({ queryKey: trpc.appTemplate.get.queryKey({ name }) });
        queryClient.invalidateQueries({ queryKey: trpc.appTemplate.list.queryKey() });
        setEditOpen(false);
      },
      onError: (err) => toast.error(err.message),
    }),
  );
  const deleteMutation = useMutation(
    trpc.appTemplate.delete.mutationOptions({
      onSuccess: () => {
        toast.success(`Deleted ${name}`);
        router.push("/templates");
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const [editOpen, setEditOpen] = useState(false);
  const [editDisplay, setEditDisplay] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  function openEdit() {
    setEditDisplay(tpl.data?.displayName ?? "");
    setEditDesc(tpl.data?.description ?? "");
    setEditOpen(true);
  }

  if (tpl.isLoading) {
    return (
      <DhCard padding={32}>
        <EmptyState icon="template" title="Loading…" />
      </DhCard>
    );
  }
  if (tpl.error || !tpl.data) {
    return (
      <DhCard padding={32}>
        <EmptyState
          icon="template"
          title="Template not found"
          body={tpl.error?.message ?? "It might have been deleted."}
          action={
            <Link href="/templates" style={{ textDecoration: "none" }}>
              <DhButton>Back to catalog</DhButton>
            </Link>
          }
        />
      </DhCard>
    );
  }

  const t = tpl.data;
  const deployedInstances = (instances.data ?? []).filter((i) => i.templateRef === t.name);
  const canMutate = t.builtin ? isAdmin : isAdmin || t.createdBy === userId;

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
            <Icon name={SOURCE_ICON[t.sourceType] ?? "template"} size={26} />
          </div>
          <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 7 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <h1 style={{ margin: 0, fontSize: 22, fontWeight: 600, letterSpacing: "-0.02em" }}>
                {t.displayName || t.name}
              </h1>
              {t.available ? (
                <PhasePill phase="Ready" size="sm" showDot />
              ) : (
                <PhasePill phase="Failed" size="sm" showDot />
              )}
              <Tag size="sm">{t.sourceType}</Tag>
              {t.builtin && <Tag size="sm" icon="cube">built-in</Tag>}
              {t.exposesWebUi && <Tag size="sm" icon="globe">web UI</Tag>}
              {t.preset && <Tag size="sm">{t.preset}</Tag>}
              {t.needsPassword && (
                <Tag size="sm" icon="key">
                  credentials
                </Tag>
              )}
            </div>
            <div style={{ fontSize: 12.5, color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}>{t.name}</div>
            {t.description && (
              <p style={{ margin: 0, fontSize: 13, color: "var(--fg-muted)", lineHeight: 1.5 }}>{t.description}</p>
            )}
          </div>
          <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
            <Link href={href.deployFromTemplate(t.name)} style={{ textDecoration: "none" }}>
              <DhButton variant="primary" icon="plus">
                Deploy
              </DhButton>
            </Link>
            {canMutate && (
              <>
                <DhButton icon="edit" onClick={openEdit}>
                  Edit
                </DhButton>
                <DhIconButton name="trash" title="Delete" onClick={() => setConfirmDelete(true)} />
              </>
            )}
          </div>
        </div>
      </DhCard>

      <div className="dh-2col">
        <DhCard padding={16}>
          <SectionHeader title="Spec" eyebrow={t.sourceType} dense />
          <SpecView t={t} />
        </DhCard>

        <DhCard padding={16}>
          <SectionHeader title="Deployed instances" eyebrow={`${deployedInstances.length} live`} dense />
          {deployedInstances.length === 0 ? (
            <div style={{ fontSize: 12.5, color: "var(--fg-subtle)" }}>Nothing using this template yet.</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {deployedInstances.map((i) => (
                <Link
                  key={i.name}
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
            </div>
          )}
        </DhCard>
      </div>

      <DhModal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title="Edit template"
        width={480}
        footer={
          <>
            <DhButton onClick={() => setEditOpen(false)}>Cancel</DhButton>
            <DhButton
              variant="primary"
              onClick={() =>
                updateMutation.mutate({
                  name: t.name,
                  displayName: editDisplay,
                  description: editDesc,
                })
              }
              disabled={updateMutation.isPending}
            >
              {updateMutation.isPending ? "Saving…" : "Save"}
            </DhButton>
          </>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <label style={{ fontSize: 12.5, fontWeight: 600 }}>Display name</label>
            <DhInput value={editDisplay} onChange={setEditDisplay} />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <label style={{ fontSize: 12.5, fontWeight: 600 }}>Description</label>
            <DhInput value={editDesc} onChange={setEditDesc} />
          </div>
          <p style={{ margin: 0, fontSize: 11.5, color: "var(--fg-subtle)" }}>
            Source type, preset, and per-source-type fields stay locked — changing them would
            re-shape running instances. Delete + recreate the template for those edits.
          </p>
        </div>
      </DhModal>

      <DhModal
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Delete template?"
        width={420}
        footer={
          <>
            <DhButton onClick={() => setConfirmDelete(false)}>Cancel</DhButton>
            <DhButton variant="danger" icon="trash" disabled={deleteMutation.isPending} onClick={() => deleteMutation.mutate({ name })}>
              {deleteMutation.isPending ? "Deleting…" : "Delete"}
            </DhButton>
          </>
        }
      >
        <p style={{ margin: 0, fontSize: 13, color: "var(--fg-muted)", lineHeight: 1.5 }}>
          Delete <strong style={{ color: "var(--fg)", fontFamily: "var(--font-mono)" }}>{name}</strong>?
          Existing instances are unaffected; no new ones can be deployed.
        </p>
      </DhModal>
    </div>
  );
}

type Template = {
  name: string;
  sourceType: string;
  preset: string;
  fields: { image: string; ports?: { name: string; port: number }[]; env?: { name: string; value: string }[]; storage?: string; resources?: { cpu?: string; memory?: string } } | null;
  helm: { repo: string; chart: string; version?: string; values?: string } | null;
  manifest: { inline: string } | null;
};

function SpecView({ t }: { t: Template }) {
  if (t.sourceType === "builtin") {
    return (
      <div style={{ fontSize: 13, color: "var(--fg-muted)", display: "flex", flexDirection: "column", gap: 8 }}>
        <div>
          Preset: <strong style={{ color: "var(--fg)" }}>{t.preset}</strong> — the operator deploys the canonical Deployment + Service + (optionally) PVC + credentials secret for this preset.
        </div>
      </div>
    );
  }
  if (t.sourceType === "fields" && t.fields) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 10, fontSize: 13 }}>
        <KV label="Image" mono>{t.fields.image}</KV>
        {t.fields.ports && t.fields.ports.length > 0 && (
          <KV label="Ports">
            {t.fields.ports.map((p) => (
              <Tag key={p.name} size="sm">
                {p.name}:{p.port}
              </Tag>
            ))}
          </KV>
        )}
        {t.fields.storage && <KV label="Storage">{t.fields.storage}</KV>}
        {t.fields.resources?.cpu && <KV label="CPU">{t.fields.resources.cpu}</KV>}
        {t.fields.resources?.memory && <KV label="Memory">{t.fields.resources.memory}</KV>}
        {t.fields.env && t.fields.env.length > 0 && (
          <KV label="Env">
            <Code multiline>{t.fields.env.map((e) => `${e.name}=${e.value}`).join("\n")}</Code>
          </KV>
        )}
      </div>
    );
  }
  if (t.sourceType === "helm" && t.helm) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 10, fontSize: 13 }}>
        <KV label="Repo" mono>{t.helm.repo}</KV>
        <KV label="Chart" mono>{t.helm.chart}</KV>
        {t.helm.version && <KV label="Version" mono>{t.helm.version}</KV>}
        {t.helm.values && (
          <KV label="Values">
            <Code multiline>{t.helm.values}</Code>
          </KV>
        )}
      </div>
    );
  }
  if (t.sourceType === "manifest" && t.manifest) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <Code multiline>{t.manifest.inline}</Code>
      </div>
    );
  }
  return <div style={{ fontSize: 13, color: "var(--fg-subtle)" }}>Spec unavailable.</div>;
}

function KV({ label, children, mono }: { label: string; children: React.ReactNode; mono?: boolean }) {
  return (
    <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
      <span style={{ fontSize: 11, color: "var(--fg-subtle)", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.06em", minWidth: 70 }}>
        {label}
      </span>
      <div style={{ flex: 1, fontFamily: mono ? "var(--font-mono)" : undefined, color: "var(--fg)" }}>{children}</div>
    </div>
  );
}
