"use client";

import { Code, Tag } from "@devhub/ui/components/dh-atoms";
import { DhButton, DhIconButton } from "@devhub/ui/components/dh-button";
import { DhInput } from "@devhub/ui/components/dh-input";
import { Icon } from "@devhub/ui/components/icon";
import { useState } from "react";

/** The API payload shape — name/value pairs sent to appInstance.create/update. */
export type EnvRow = { name: string; value: string };

/** Editor-state row: an EnvRow plus a stable id so React keys survive deletes. */
export type EnvDraftRow = { id: string; name: string; value: string };

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A fresh, empty draft row carrying a unique id. */
export function newEnvRow(): EnvDraftRow {
  return { id: crypto.randomUUID(), name: "", value: "" };
}

/** Maps an API envOverrides payload into editor draft rows. */
export function envRowsFromOverrides(overrides: EnvRow[]): EnvDraftRow[] {
  return overrides.map((o) => ({
    id: crypto.randomUUID(),
    name: o.name,
    value: o.value,
  }));
}

/** Named rows reduced to the API payload shape (id stripped, blanks dropped). */
export function trimEnvRows(rows: EnvDraftRow[]): EnvRow[] {
  return rows
    .filter((r) => r.name.trim() !== "")
    .map((r) => ({ name: r.name, value: r.value }));
}

/** True when every named row carries a valid environment variable name. */
export function envRowsValid(rows: EnvDraftRow[]): boolean {
  return trimEnvRows(rows).every((r) => ENV_NAME_RE.test(r.name));
}

interface EnvOverridesEditorProps {
  rows: EnvDraftRow[];
  onChange: (rows: EnvDraftRow[]) => void;
  /**
   * When true the editor sits behind a collapsible "Environment overrides"
   * toggle (deploy wizard). When false it renders always-open (edit modal).
   */
  collapsible?: boolean;
}

/**
 * Name/value row editor for AppInstance environment overrides. Shared by the
 * deploy wizard (`new-instance-client`) and the instance-detail edit modal so
 * both validate identically — see `trimEnvRows` / `envRowsValid`.
 */
export function EnvOverridesEditor({
  rows,
  onChange,
  collapsible = false,
}: EnvOverridesEditorProps) {
  const [expanded, setExpanded] = useState(!collapsible);
  const named = trimEnvRows(rows);

  const body = (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <span style={{ fontSize: 11.5, color: "var(--fg-subtle)" }}>
        Names matching the template's vars replace the value; new names are
        appended. Useful for tweaking <Code>POSTGRES_DB</Code>,{" "}
        <Code>MINIO_ROOT_USER</Code>, or adding custom config.
      </span>
      {rows.length === 0 ? (
        <div style={{ fontSize: 12, color: "var(--fg-subtle)" }}>No overrides yet.</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {rows.map((row, idx) => {
            const nameInvalid =
              row.name.trim() !== "" && !ENV_NAME_RE.test(row.name);
            return (
              <div
                key={row.id}
                style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 6 }}
              >
                <DhInput
                  value={row.name}
                  onChange={(v) =>
                    onChange(rows.map((r, i) => (i === idx ? { ...r, name: v } : r)))
                  }
                  placeholder="NAME"
                  mono
                  error={nameInvalid || undefined}
                />
                <DhInput
                  value={row.value}
                  onChange={(v) =>
                    onChange(rows.map((r, i) => (i === idx ? { ...r, value: v } : r)))
                  }
                  placeholder="value"
                  mono
                />
                <DhIconButton
                  name="trash"
                  title="Remove"
                  onClick={() => onChange(rows.filter((_, i) => i !== idx))}
                />
              </div>
            );
          })}
        </div>
      )}
      <div>
        <DhButton
          size="sm"
          icon="plus"
          onClick={() => onChange([...rows, newEnvRow()])}
        >
          Add variable
        </DhButton>
      </div>
    </div>
  );

  if (!collapsible) return body;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          background: "transparent",
          border: "none",
          padding: 0,
          cursor: "pointer",
          fontSize: 12.5,
          fontWeight: 600,
          color: "var(--fg)",
        }}
      >
        <Icon
          name={expanded ? "chevronDown" : "chevronRight"}
          size={14}
          color="var(--fg-subtle)"
        />
        Environment overrides
        {named.length > 0 && <Tag size="sm">{named.length}</Tag>}
      </button>
      {expanded && body}
    </div>
  );
}
