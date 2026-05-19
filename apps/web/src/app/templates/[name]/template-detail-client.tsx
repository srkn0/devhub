"use client";

import { Code, EmptyState, SectionHeader, Tag } from "@devhub/ui/components/dh-atoms";
import { DhButton, DhIconButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { DhInput } from "@devhub/ui/components/dh-input";
import { DhModal } from "@devhub/ui/components/dh-modal";
import { Icon } from "@devhub/ui/components/icon";
import { KeyValueRow, Row, Stack } from "@devhub/ui/components/layout";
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
  custom: "server",
  helm: "globe",
  manifest: "code",
};

function displaySourceType(sourceType: string): string {
  return sourceType === "builtin" ? "builtin" : "custom";
}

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
  // Built-ins are operator-managed (seeded on every restart) — even admins
  // shouldn't be able to delete or rename them from the UI. The API
  // refuses the mutation server-side as a backstop.
  const canMutate = !t.builtin && (isAdmin || t.createdBy === userId);

  return (
    <Stack gap={18}>
      <DhCard padding={0} style={{ overflow: "hidden" }}>
        <Row align="start" gap={16} style={{ padding: "22px 24px" }}>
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
          <Stack gap={7} style={{ flex: 1, minWidth: 0 }}>
            <Row gap={10} wrap>
              <h1 style={{ margin: 0, fontSize: 22, fontWeight: 600, letterSpacing: "-0.02em" }}>
                {t.displayName || t.name}
              </h1>
              {t.available ? (
                <PhasePill phase="Ready" size="sm" showDot />
              ) : (
                <PhasePill phase="Failed" size="sm" showDot />
              )}
              <Tag size="sm">{displaySourceType(t.sourceType)}</Tag>
              {t.builtin && <Tag size="sm" icon="cube">built-in</Tag>}
              {t.exposesWebUi && <Tag size="sm" icon="globe">web UI</Tag>}
              {t.preset && <Tag size="sm">{t.preset}</Tag>}
              {t.needsPassword && (
                <Tag size="sm" icon="key">
                  credentials
                </Tag>
              )}
            </Row>
            <div style={{ fontSize: 12.5, color: "var(--fg-muted)", fontFamily: "var(--font-mono)" }}>{t.name}</div>
            {t.description && (
              <p style={{ margin: 0, fontSize: 13, color: "var(--fg-muted)", lineHeight: 1.5 }}>{t.description}</p>
            )}
          </Stack>
          <Row gap={6} style={{ flexShrink: 0 }}>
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
          </Row>
        </Row>
      </DhCard>

      <div className="dh-2col">
        <DhCard padding={16}>
          <SectionHeader title="Spec" eyebrow={displaySourceType(t.sourceType)} dense />
          <SpecView t={t} />
        </DhCard>

        <DhCard padding={16}>
          <SectionHeader title="Deployed instances" eyebrow={`${deployedInstances.length} live`} dense />
          {deployedInstances.length === 0 ? (
            <div style={{ fontSize: 12.5, color: "var(--fg-subtle)" }}>Nothing using this template yet.</div>
          ) : (
            <Stack gap={6}>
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
            </Stack>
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
        <Stack gap={16}>
          <Stack gap={6}>
            <label style={{ fontSize: 12.5, fontWeight: 600 }}>Display name</label>
            <DhInput value={editDisplay} onChange={setEditDisplay} />
          </Stack>
          <Stack gap={6}>
            <label style={{ fontSize: 12.5, fontWeight: 600 }}>Description</label>
            <DhInput value={editDesc} onChange={setEditDesc} />
          </Stack>
          <p style={{ margin: 0, fontSize: 11.5, color: "var(--fg-subtle)" }}>
            Source type, preset, and per-source-type fields stay locked — changing them would
            re-shape running instances. Delete + recreate the template for those edits.
          </p>
        </Stack>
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
    </Stack>
  );
}

type Template = {
  name: string;
  sourceType: string;
  preset: string;
  custom: { image: string; ports?: { name: string; port: number }[]; env?: { name: string; value: string }[]; storage?: string; resources?: { cpu?: string; memory?: string } } | null;
  helm: { repo: string; chart: string; version?: string; values?: string } | null;
  manifest: { inline: string } | null;
};

function SpecView({ t }: { t: Template }) {
  if (t.sourceType === "builtin") {
    return (
      <Stack gap={8} style={{ fontSize: 13, color: "var(--fg-muted)" }}>
        <div>
          Preset: <strong style={{ color: "var(--fg)" }}>{t.preset}</strong> — the operator deploys the canonical Deployment + Service + (optionally) PVC + credentials secret for this preset.
        </div>
      </Stack>
    );
  }
  if (t.sourceType === "custom" && t.custom) {
    return (
      <Stack gap={10} style={{ fontSize: 13 }}>
        <KeyValueRow label="Image" labelWidth={70} mono>{t.custom.image}</KeyValueRow>
        {t.custom.ports && t.custom.ports.length > 0 && (
          <KeyValueRow label="Ports" labelWidth={70}>
            {t.custom.ports.map((p) => (
              <Tag key={p.name} size="sm">
                {p.name}:{p.port}
              </Tag>
            ))}
          </KeyValueRow>
        )}
        {t.custom.storage && <KeyValueRow label="Storage" labelWidth={70}>{t.custom.storage}</KeyValueRow>}
        {t.custom.resources?.cpu && <KeyValueRow label="CPU" labelWidth={70}>{t.custom.resources.cpu}</KeyValueRow>}
        {t.custom.resources?.memory && <KeyValueRow label="Memory" labelWidth={70}>{t.custom.resources.memory}</KeyValueRow>}
        {t.custom.env && t.custom.env.length > 0 && (
          <KeyValueRow label="Env" labelWidth={70}>
            <Code multiline>{t.custom.env.map((e) => `${e.name}=${e.value}`).join("\n")}</Code>
          </KeyValueRow>
        )}
      </Stack>
    );
  }
  if (t.sourceType === "helm" && t.helm) {
    return (
      <Stack gap={10} style={{ fontSize: 13 }}>
        <KeyValueRow label="Repo" labelWidth={70} mono>{t.helm.repo}</KeyValueRow>
        <KeyValueRow label="Chart" labelWidth={70} mono>{t.helm.chart}</KeyValueRow>
        {t.helm.version && <KeyValueRow label="Version" labelWidth={70} mono>{t.helm.version}</KeyValueRow>}
        {t.helm.values && (
          <KeyValueRow label="Values" labelWidth={70}>
            <Code multiline>{t.helm.values}</Code>
          </KeyValueRow>
        )}
      </Stack>
    );
  }
  if (t.sourceType === "manifest" && t.manifest) {
    return (
      <Stack gap={8}>
        <Code multiline>{t.manifest.inline}</Code>
      </Stack>
    );
  }
  return <div style={{ fontSize: 13, color: "var(--fg-subtle)" }}>Spec unavailable.</div>;
}
