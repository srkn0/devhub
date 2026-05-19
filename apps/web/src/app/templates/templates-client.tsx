"use client";

import { DhListSkeleton, EmptyState, Tag } from "@devhub/ui/components/dh-atoms";
import { DhButton, DhIconButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { DhInput } from "@devhub/ui/components/dh-input";
import { DhModal } from "@devhub/ui/components/dh-modal";
import { FilterChips } from "@devhub/ui/components/filter-chips";
import { Icon } from "@devhub/ui/components/icon";
import { PageHeader } from "@devhub/ui/components/page-header";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { href } from "@/lib/href";
import { trpc } from "@/utils/trpc";

type SourceFilter = "All" | "builtin" | "custom";
const SOURCE_OPTIONS: readonly SourceFilter[] = ["All", "builtin", "custom"] as const;

const SOURCE_ICON: Record<string, string> = {
  builtin: "cube",
  custom: "server",
  helm: "globe",
  manifest: "code",
};

// Catalog groups every user-defined source (custom/helm/manifest) under "custom".
// The create form still distinguishes between them; this is display-only.
function displaySourceType(sourceType: string): string {
  return sourceType === "builtin" ? "builtin" : "custom";
}

export default function TemplatesClient({
  isAdmin,
  userId,
}: {
  isAdmin: boolean;
  userId: string;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const templates = useQuery(trpc.appTemplate.list.queryOptions());
  const instances = useQuery(trpc.appInstance.list.queryOptions());

  const deleteMutation = useMutation(
    trpc.appTemplate.delete.mutationOptions({
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: trpc.appTemplate.list.queryKey() });
        setConfirmDelete(null);
        toast.success("Template deleted");
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<SourceFilter>("All");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const data = templates.data ?? [];
    return data.filter((t) => {
      if (filter !== "All" && displaySourceType(t.sourceType) !== filter) return false;
      if (q && !(t.displayName + t.name + t.description).toLowerCase().includes(q.toLowerCase())) return false;
      return true;
    });
  }, [templates.data, q, filter]);

  const counts = useMemo(() => {
    const data = templates.data ?? [];
    return {
      All: data.length,
      builtin: data.filter((t) => t.sourceType === "builtin").length,
      custom: data.filter((t) => t.sourceType !== "builtin").length,
    } as Record<SourceFilter, number>;
  }, [templates.data]);

  // "used by N" lookup keyed by template ref.
  const usageCount = useMemo(() => {
    const map: Record<string, number> = {};
    instances.data?.forEach((i) => {
      map[i.templateRef] = (map[i.templateRef] ?? 0) + 1;
    });
    return map;
  }, [instances.data]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <PageHeader
        title="Template catalog"
        subtitle="Curated services any developer can deploy. Admins can add, edit, or disable templates."
        actions={
          <>
            <Link href="/templates/new" style={{ textDecoration: "none" }}>
              <DhButton icon="plus">New template</DhButton>
            </Link>
            <Link href="/app-instances/new" style={{ textDecoration: "none" }}>
              <DhButton variant="primary" icon="server">
                Deploy app
              </DhButton>
            </Link>
          </>
        }
      />

      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
        <DhInput
          value={q}
          onChange={setQ}
          placeholder="Search templates…"
          prefix={<Icon name="search" size={14} />}
          containerStyle={{ flex: 1, maxWidth: 360 }}
        />
        <FilterChips options={SOURCE_OPTIONS} value={filter} onChange={setFilter} counts={counts} />
      </div>

      {templates.isLoading ? (
        <DhListSkeleton count={6} />
      ) : filtered.length === 0 ? (
        <DhCard padding={36}>
          <EmptyState
            icon="template"
            title="No templates"
            body="Admins can create a custom template from an image, Helm chart, or raw YAML. Built-in services are seeded by the operator."
            action={
              <Link href="/templates/new" style={{ textDecoration: "none" }}>
                <DhButton icon="plus">New template</DhButton>
              </Link>
            }
          />
        </DhCard>
      ) : (
        <div className="dh-card-grid">
          {filtered.map((t) => {
            const used = usageCount[t.name] ?? 0;
            // Built-in templates are seeded by the operator on startup and
            // would be re-seeded on the next restart anyway — disabling the
            // delete button makes the contract explicit. The API also
            // refuses the mutation as a backstop.
            const canDelete = !t.builtin && (isAdmin || t.createdBy === userId);
            return (
              <DhCard
                key={t.name}
                padding={16}
                interactive
                onClick={() => router.push(href.template(t.name))}
                style={{ display: "flex", flexDirection: "column", gap: 10 }}
              >
                <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
                  <div
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 8,
                      flexShrink: 0,
                      background: "var(--accent-soft)",
                      color: "var(--accent)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Icon name={SOURCE_ICON[t.sourceType] ?? "template"} size={17} />
                  </div>
                  <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                    <span style={{ fontSize: 14, fontWeight: 600, letterSpacing: "-0.01em" }}>
                      {t.displayName || t.name}
                    </span>
                    <span style={{ fontSize: 11.5, color: "var(--fg-subtle)", fontFamily: "var(--font-mono)" }}>
                      {t.name}
                    </span>
                  </div>
                  {canDelete && (
                    <div onClick={(e) => e.stopPropagation()}>
                      <DhIconButton
                        name="trash"
                        size="sm"
                        title="Delete"
                        onClick={() => setConfirmDelete(t.name)}
                      />
                    </div>
                  )}
                </div>

                {t.description && (
                  <p
                    style={{
                      margin: 0,
                      fontSize: 12.5,
                      color: "var(--fg-muted)",
                      lineHeight: 1.5,
                      display: "-webkit-box",
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: "vertical",
                      overflow: "hidden",
                    }}
                  >
                    {t.description}
                  </p>
                )}

                <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: "auto" }}>
                  <Tag size="sm">{displaySourceType(t.sourceType)}</Tag>
                  {t.builtin && <Tag size="sm" icon="cube">built-in</Tag>}
                  {t.exposesWebUi && <Tag size="sm" icon="globe">web UI</Tag>}
                  {t.preset && <Tag size="sm">{t.preset}</Tag>}
                  {t.image && (
                    <Tag size="sm" style={{ fontFamily: "var(--font-mono)" }}>
                      {t.image}
                    </Tag>
                  )}
                  {t.chart && <Tag size="sm">{t.chart}</Tag>}
                  {t.needsPassword && <Tag size="sm" icon="key">credentials</Tag>}
                  {!t.available && (
                    <Tag size="sm" style={{ background: "var(--status-failed-bg)", color: "var(--status-failed)" }}>
                      unavailable
                    </Tag>
                  )}
                  {used > 0 && (
                    <Tag size="sm" color="accent">
                      used by {used}
                    </Tag>
                  )}
                </div>
              </DhCard>
            );
          })}
        </div>
      )}

      <DhModal
        open={!!confirmDelete}
        onClose={() => setConfirmDelete(null)}
        title="Delete template?"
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
          Delete <strong style={{ color: "var(--fg)", fontFamily: "var(--font-mono)" }}>{confirmDelete}</strong>?
          Existing instances of this template aren&rsquo;t affected, but no new ones can be deployed.
        </p>
      </DhModal>
    </div>
  );
}
