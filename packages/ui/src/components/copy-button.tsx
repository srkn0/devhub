"use client";

import type { CSSProperties } from "react";
import { useState } from "react";
import { toast } from "sonner";

import { Icon } from "./icon";

export interface CopyButtonProps {
  text: string;
  label?: string;
  size?: number;
  style?: CSSProperties;
  asPill?: boolean;
}

export function CopyButton({ text, label, size = 14, style, asPill }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);

  async function onCopy(e: React.MouseEvent) {
    e.stopPropagation();
    // `navigator.clipboard` is undefined on non-secure origins (plain HTTP).
    // Surface that explicitly — otherwise the copy silently no-ops and the
    // "Copied" confirmation would be a lie.
    if (!navigator.clipboard) {
      toast.error("Copy requires HTTPS");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      toast.error("Failed to copy to clipboard");
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  if (asPill) {
    return (
      <button
        type="button"
        onClick={onCopy}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          height: 26,
          padding: "0 9px",
          fontSize: 11.5,
          fontWeight: 500,
          background: "var(--bg-sunken)",
          color: copied ? "var(--status-ready)" : "var(--fg-muted)",
          borderRadius: "var(--r-2)",
          border: "1px solid var(--border)",
          ...style,
        }}
      >
        <Icon name={copied ? "check" : "copy"} size={12} />
        {copied ? "Copied" : label || "Copy"}
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onCopy}
      title={copied ? "Copied" : "Copy"}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: 26,
        height: 26,
        borderRadius: 6,
        color: copied ? "var(--status-ready)" : "var(--fg-subtle)",
        background: "transparent",
        border: 0,
        cursor: "pointer",
        transition: "color 120ms ease, background 120ms ease",
        ...style,
      }}
      onMouseEnter={(e) => {
        if (!copied) e.currentTarget.style.background = "var(--bg-hover)";
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.background = "transparent";
      }}
    >
      <Icon name={copied ? "check" : "copy"} size={size} />
    </button>
  );
}
