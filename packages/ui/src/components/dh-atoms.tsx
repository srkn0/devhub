"use client";

// Small primitives ported from docs/design/devhub-dashboard/src/primitives.jsx:
// Tag, Avatar, Tip, SectionHeader, EmptyState, Code, Kbd, DevhubMark, DhSkeleton, Divider.

import type { CSSProperties, HTMLAttributes, ReactNode } from "react";
import { useState } from "react";

import { Icon, type IconName } from "./icon";

/* ─── Tag / chip ─── */
const TAG_SIZE = {
  sm: { h: 20, px: 6, fs: 11 },
  md: { h: 22, px: 8, fs: 11.5 },
} as const;

export interface TagProps {
  children?: ReactNode;
  color?: "accent" | "default";
  size?: keyof typeof TAG_SIZE;
  icon?: IconName | string;
  style?: CSSProperties;
}

export function Tag({ children, color, size = "md", icon, style }: TagProps) {
  const s = TAG_SIZE[size];
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        height: s.h,
        padding: `0 ${s.px}px`,
        fontSize: s.fs,
        fontWeight: 500,
        borderRadius: "var(--r-2)",
        background: color === "accent" ? "var(--accent-soft)" : "var(--bg-sunken)",
        color: color === "accent" ? "var(--accent)" : "var(--fg-muted)",
        border: "1px solid var(--border)",
        ...style,
      }}
    >
      {icon && <Icon name={icon} size={11} />}
      {children}
    </span>
  );
}

/* ─── Avatar ─── */
export interface AvatarProps {
  name: string;
  size?: number;
  color?: string;
}

export function Avatar({ name, size = 28, color }: AvatarProps) {
  const initials = (name || "?")
    .split(/\s+/)
    .map((s) => s[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  let h = 0;
  for (let i = 0; i < (name || "").length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
  const bg = color || `oklch(0.62 0.13 ${h})`;
  return (
    <span
      style={{
        width: size,
        height: size,
        borderRadius: 999,
        background: bg,
        color: "white",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: size * 0.4,
        fontWeight: 600,
        letterSpacing: "-0.02em",
        flexShrink: 0,
      }}
    >
      {initials}
    </span>
  );
}

/* ─── Tip (light tooltip) ─── */
export interface TipProps {
  label: ReactNode;
  children: ReactNode;
}

export function Tip({ children, label }: TipProps) {
  const [show, setShow] = useState(false);
  return (
    <span
      style={{ position: "relative", display: "inline-flex" }}
      onMouseEnter={() => setShow(true)}
      onMouseLeave={() => setShow(false)}
    >
      {children}
      {show && (
        <span
          style={{
            position: "absolute",
            top: "calc(100% + 6px)",
            left: "50%",
            transform: "translateX(-50%)",
            background: "var(--fg)",
            color: "var(--fg-inverse)",
            padding: "5px 8px",
            fontSize: 11,
            borderRadius: 6,
            whiteSpace: "nowrap",
            zIndex: 50,
            pointerEvents: "none",
            boxShadow: "var(--shadow-2)",
          }}
        >
          {label}
        </span>
      )}
    </span>
  );
}

/* ─── SectionHeader ─── */
export interface SectionHeaderProps {
  title: ReactNode;
  eyebrow?: ReactNode;
  action?: ReactNode;
  dense?: boolean;
  style?: CSSProperties;
}

export function SectionHeader({ title, eyebrow, action, dense, style }: SectionHeaderProps) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        marginBottom: dense ? 8 : 12,
        ...style,
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
        {eyebrow && (
          <span
            style={{
              fontSize: 10.5,
              letterSpacing: "0.08em",
              fontWeight: 600,
              textTransform: "uppercase",
              color: "var(--fg-subtle)",
            }}
          >
            {eyebrow}
          </span>
        )}
        <h3 style={{ margin: 0, fontSize: dense ? 13 : 14, fontWeight: 600, letterSpacing: "-0.01em" }}>{title}</h3>
      </div>
      {action}
    </div>
  );
}

/* ─── EmptyState ─── */
export interface EmptyStateProps {
  icon?: IconName | string;
  title?: ReactNode;
  body?: ReactNode;
  action?: ReactNode;
}

export function EmptyState({ icon = "drop", title, body, action }: EmptyStateProps) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        padding: "32px 16px",
        textAlign: "center",
        color: "var(--fg-muted)",
        gap: 12,
      }}
    >
      <div
        style={{
          width: 44,
          height: 44,
          borderRadius: 999,
          background: "var(--bg-sunken)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          color: "var(--fg-muted)",
        }}
      >
        <Icon name={icon} size={20} />
      </div>
      {title && <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--fg)" }}>{title}</div>}
      {body && <div style={{ fontSize: 12.5, maxWidth: 320, lineHeight: 1.5 }}>{body}</div>}
      {action}
    </div>
  );
}

/* ─── Code block ─── */
export interface CodeProps extends HTMLAttributes<HTMLElement> {
  multiline?: boolean;
  children?: ReactNode;
}

export function Code({ children, multiline, style, ...rest }: CodeProps) {
  return (
    <code
      style={{
        fontFamily: "var(--font-mono)",
        fontSize: 11.5,
        background: "var(--code-bg)",
        padding: multiline ? "10px 12px" : "1px 6px",
        borderRadius: 5,
        color: "var(--fg)",
        border: multiline ? "1px solid var(--border)" : "none",
        display: multiline ? "block" : "inline",
        whiteSpace: multiline ? "pre" : undefined,
        overflowX: multiline ? "auto" : undefined,
        ...style,
      }}
      {...rest}
    >
      {children}
    </code>
  );
}

/* ─── Kbd ─── */
export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        minWidth: 18,
        height: 18,
        padding: "0 4px",
        fontSize: 10.5,
        fontFamily: "var(--font-mono)",
        fontWeight: 500,
        background: "var(--bg-sunken)",
        color: "var(--fg-muted)",
        border: "1px solid var(--border)",
        borderRadius: 4,
      }}
    >
      {children}
    </kbd>
  );
}

/* ─── DevhubMark logo ─── */
export function DevhubMark({ size = 22, color }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <rect x="2" y="2" width="28" height="28" rx="8" fill={color || "var(--accent)"} />
      <path d="M9 12 L16 8 L23 12 L16 16 Z" fill="white" fillOpacity="0.95" />
      <path d="M9 12 V 20 L16 24 V 16 Z" fill="white" fillOpacity="0.55" />
      <path d="M23 12 V 20 L16 24 V 16 Z" fill="white" fillOpacity="0.78" />
    </svg>
  );
}

/* ─── DhSkeleton ─── */
export function DhSkeleton({
  w = "100%",
  h = 14,
  style,
}: {
  w?: number | string;
  h?: number | string;
  style?: CSSProperties;
}) {
  return (
    <span
      style={{
        display: "inline-block",
        width: w,
        height: h,
        borderRadius: 4,
        background: "linear-gradient(90deg, var(--bg-sunken), var(--bg-hover), var(--bg-sunken))",
        backgroundSize: "200% 100%",
        animation: "dh-pulse-soft 1.4s ease-in-out infinite",
        ...style,
      }}
    />
  );
}

/**
 * Renders N card-shaped skeletons in the same grid the live data lands in.
 * Use on list pages to avoid the page jumping when data arrives.
 */
export function DhListSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div className="dh-card-grid">
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          style={{
            background: "var(--bg-elev)",
            border: "1px solid var(--border)",
            borderRadius: "var(--r-3)",
            padding: 16,
            display: "flex",
            flexDirection: "column",
            gap: 10,
            minHeight: 132,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <DhSkeleton w={32} h={32} style={{ borderRadius: 8 }} />
            <div style={{ display: "flex", flexDirection: "column", gap: 4, flex: 1 }}>
              <DhSkeleton w="60%" h={12} />
              <DhSkeleton w="40%" h={10} />
            </div>
          </div>
          <DhSkeleton h={10} w="90%" />
          <DhSkeleton h={10} w="70%" />
          <div style={{ display: "flex", gap: 6, marginTop: "auto" }}>
            <DhSkeleton w={42} h={16} style={{ borderRadius: 999 }} />
            <DhSkeleton w={54} h={16} style={{ borderRadius: 999 }} />
          </div>
        </div>
      ))}
    </div>
  );
}

/* ─── Divider ─── */
export function Divider({ vertical, style }: { vertical?: boolean; style?: CSSProperties }) {
  return (
    <div
      style={{
        background: "var(--border)",
        ...(vertical ? { width: 1, alignSelf: "stretch" } : { height: 1, width: "100%" }),
        ...style,
      }}
    />
  );
}
