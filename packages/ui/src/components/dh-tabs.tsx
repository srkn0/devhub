"use client";

import type { CSSProperties } from "react";

import { Icon, type IconName } from "./icon";

export interface DhTab {
  value: string;
  label: string;
  icon?: IconName | string;
  count?: number;
}

export interface DhTabsProps {
  value: string;
  onChange?: (next: string) => void;
  tabs: DhTab[];
  style?: CSSProperties;
}

export function DhTabs({ value, onChange, tabs, style }: DhTabsProps) {
  return (
    <div role="tablist" style={{ display: "flex", gap: 2, borderBottom: "1px solid var(--border)", ...style }}>
      {tabs.map((t) => {
        const active = value === t.value;
        return (
          <button
            key={t.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange?.(t.value)}
            style={{
              position: "relative",
              padding: "10px 14px",
              fontSize: 13,
              fontWeight: active ? 600 : 500,
              color: active ? "var(--fg)" : "var(--fg-muted)",
              display: "inline-flex",
              alignItems: "center",
              gap: 7,
              cursor: "pointer",
              background: "transparent",
              border: 0,
              transition: "color 120ms ease",
            }}
          >
            {t.icon && <Icon name={t.icon} size={14} />}
            {t.label}
            {t.count != null && (
              <span
                style={{
                  fontSize: 11,
                  padding: "0 5px",
                  height: 17,
                  lineHeight: "17px",
                  background: "var(--bg-sunken)",
                  color: "var(--fg-muted)",
                  borderRadius: 4,
                  fontWeight: 500,
                }}
              >
                {t.count}
              </span>
            )}
            {active && (
              <span
                style={{
                  position: "absolute",
                  left: 0,
                  right: 0,
                  bottom: -1,
                  height: 2,
                  background: "var(--accent)",
                  borderRadius: 2,
                }}
              />
            )}
          </button>
        );
      })}
    </div>
  );
}
