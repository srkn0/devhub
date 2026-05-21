"use client";

import type { auditRouter } from "@devhub/api/routers/audit";
import { Avatar, EmptyState, SectionHeader, Tag } from "@devhub/ui/components/dh-atoms";
import type { inferRouterOutputs } from "@trpc/server";
import { DhButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { DhInput } from "@devhub/ui/components/dh-input";
import { Icon, type IconName } from "@devhub/ui/components/icon";
import { PageHeader } from "@devhub/ui/components/page-header";
import { relTime } from "@devhub/ui/lib/time";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { trpc } from "@/utils/trpc";

// `AuditRow` / `AuditPage` are derived from the audit.list procedure so the
// row rendering can never silently drift from the API. Two deliberate twists:
//
//  1. We infer against the *audit router alone*. `inferRouterOutputs` over the
//     whole app router is too deep to index into and trips TS2589 ("Type
//     instantiation is excessively deep").
//  2. `metadata` is overridden back to `unknown`. The procedure returns it as
//     Prisma's recursive `JsonValue`; carrying that through the array +
//     flat-map below is what actually triggers TS2589. The UI only ever
//     JSON.stringifies it, so `unknown` is both sufficient and safe.
type AuditListOutput = inferRouterOutputs<typeof auditRouter>["list"];
type AuditRow = Omit<AuditListOutput["entries"][number], "metadata"> & {
  metadata: unknown;
};
interface AuditPage {
  entries: AuditRow[];
  nextCursor: AuditListOutput["nextCursor"];
}

const ACTION_META: Record<string, { icon: IconName; label: string }> = {
  "env.create": { icon: "plus", label: "created environment" },
  "env.delete": { icon: "trash", label: "deleted environment" },
  "env.member.add": { icon: "users", label: "added member to" },
  "env.member.remove": { icon: "users", label: "removed member from" },
  "env.member.leave": { icon: "arrowRight", label: "left" },
  "instance.create": { icon: "server", label: "deployed" },
  "instance.delete": { icon: "trash", label: "deleted instance" },
  "instance.restart": { icon: "restart", label: "restarted" },
  "workspace.create": { icon: "workspace", label: "created workspace" },
  "workspace.delete": { icon: "trash", label: "deleted workspace" },
  "workspace.restart": { icon: "restart", label: "restarted workspace" },
  "template.create": { icon: "template", label: "created template" },
  "template.delete": { icon: "trash", label: "deleted template" },
};

function metaFor(action: string) {
  return ACTION_META[action] || { icon: "info" as IconName, label: action.replace(/\./g, " ") };
}

const PAGE_SIZE = 50;

export default function AuditClient() {
  const audit = useInfiniteQuery({
    ...trpc.audit.list.infiniteQueryOptions(
      { limit: PAGE_SIZE },
      { getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined },
    ),
  });
  const [q, setQ] = useState("");

  // Bridge the InfiniteData wrapper to our page shape. The cast is unavoidable
  // here: inferring `audit.data.pages` through TanStack's InfiniteData generic
  // trips TS2589. `AuditRow` (the part we actually render) is still derived
  // from the real API output, so only the page envelope is asserted.
  const pages = (audit.data?.pages ?? []) as unknown as AuditPage[];
  const rows: AuditRow[] = useMemo(() => pages.flatMap((p) => p.entries), [pages]);
  const filtered = useMemo<AuditRow[]>(() => {
    if (!q.trim()) return rows;
    const needle = q.toLowerCase();
    return rows.filter(
      (r) =>
        r.action.toLowerCase().includes(needle) ||
        r.resourceId.toLowerCase().includes(needle) ||
        r.actor.name.toLowerCase().includes(needle) ||
        r.actor.email.toLowerCase().includes(needle),
    );
  }, [rows, q]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <PageHeader
        title="Audit log"
        subtitle="Every mutation that wrote a row to the audit_log table. Admin-only."
      />

      <DhInput
        value={q}
        onChange={setQ}
        placeholder="Search action / resource / actor…"
        prefix={<Icon name="search" size={14} />}
        containerStyle={{ maxWidth: 420 }}
      />

      {audit.isLoading && !audit.data ? (
        <DhCard padding={32}>
          <EmptyState icon="list" title="Loading…" />
        </DhCard>
      ) : filtered.length === 0 ? (
        <DhCard padding={36}>
          <EmptyState
            icon="list"
            title={q ? "No matches" : "No audit entries yet"}
            body="Entries are written by environment create/delete and member changes. Other mutations get audited next milestone."
          />
        </DhCard>
      ) : (
        <DhCard padding={0}>
          <div style={{ padding: "10px 14px", borderBottom: "1px solid var(--border)" }}>
            <SectionHeader title={`${filtered.length} entries`} dense />
          </div>
          <div>
            {filtered.map((r) => {
              const meta = metaFor(r.action);
              return (
                <div
                  key={r.id}
                  style={{
                    display: "flex",
                    alignItems: "flex-start",
                    gap: 12,
                    padding: "12px 16px",
                    borderTop: "1px solid var(--border)",
                  }}
                >
                  <div
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: 999,
                      flexShrink: 0,
                      marginTop: 1,
                      background: "var(--bg-sunken)",
                      color: "var(--fg-muted)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <Icon name={meta.icon} size={14} />
                  </div>
                  <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 3 }}>
                    <div style={{ fontSize: 13, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                      <Avatar name={r.actor.name || r.actor.email} size={20} />
                      <span style={{ fontWeight: 600 }}>{r.actor.isYou ? "you" : r.actor.name || r.actor.email}</span>
                      <span style={{ color: "var(--fg-muted)" }}>{meta.label}</span>
                      <span style={{ fontWeight: 600, fontFamily: "var(--font-mono)", fontSize: 12 }}>{r.resourceId}</span>
                      <Tag size="sm" style={{ fontFamily: "var(--font-mono)" }}>
                        {r.action}
                      </Tag>
                    </div>
                    {!!r.metadata && typeof r.metadata === "object" && Object.keys(r.metadata as object).length > 0 && (
                      <code
                        style={{
                          fontSize: 11.5,
                          fontFamily: "var(--font-mono)",
                          color: "var(--fg-subtle)",
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {JSON.stringify(r.metadata)}
                      </code>
                    )}
                  </div>
                  <span style={{ fontSize: 11, color: "var(--fg-subtle)", flexShrink: 0 }}>
                    {relTime(r.createdAt)}
                  </span>
                </div>
              );
            })}
          </div>
        </DhCard>
      )}

      {audit.hasNextPage && (
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6, paddingTop: 4 }}>
          {q && (
            <span style={{ fontSize: 11.5, color: "var(--fg-subtle)" }}>
              Search applies to the {rows.length} loaded entries — fetch more to extend it.
            </span>
          )}
          <DhButton
            onClick={() => audit.fetchNextPage()}
            disabled={audit.isFetchingNextPage}
          >
            {audit.isFetchingNextPage ? "Loading…" : "Load more"}
          </DhButton>
        </div>
      )}
    </div>
  );
}
