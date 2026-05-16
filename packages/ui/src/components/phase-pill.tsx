"use client";

import type { CSSProperties } from "react";

import { Icon, type IconName } from "./icon";

export type PhaseName =
  | "Ready"
  | "Provisioning"
  | "Failed"
  | "Terminating"
  | "Unknown"
  | "Degraded";

export interface PhaseMeta {
  color: string;
  bg: string;
  icon: IconName;
  label: string;
}

export const PHASE_META: Record<PhaseName, PhaseMeta> = {
  Ready: { color: "var(--status-ready)", bg: "var(--status-ready-bg)", icon: "checkCircle", label: "Ready" },
  Provisioning: { color: "var(--status-prov)", bg: "var(--status-prov-bg)", icon: "clock", label: "Provisioning" },
  Failed: { color: "var(--status-failed)", bg: "var(--status-failed-bg)", icon: "xCircle", label: "Failed" },
  Terminating: { color: "var(--status-term)", bg: "var(--status-term-bg)", icon: "clock", label: "Terminating" },
  Unknown: { color: "var(--status-term)", bg: "var(--status-term-bg)", icon: "helpCircle", label: "Unknown" },
  Degraded: { color: "var(--status-failed)", bg: "var(--status-failed-bg)", icon: "alert", label: "Degraded" },
};

const SIZE_MAP = {
  sm: { h: 20, px: 7, fs: 11, gap: 5, dot: 5 },
  md: { h: 24, px: 9, fs: 12, gap: 6, dot: 6 },
  lg: { h: 28, px: 11, fs: 13, gap: 7, dot: 7 },
} as const;

export interface PhasePillProps {
  phase: PhaseName | string;
  size?: keyof typeof SIZE_MAP;
  showDot?: boolean;
  style?: CSSProperties;
}

export function PhasePill({ phase, size = "md", showDot, style }: PhasePillProps) {
  const meta = (PHASE_META as Record<string, PhaseMeta>)[phase] || PHASE_META.Unknown;
  const s = SIZE_MAP[size];
  const animated = phase === "Provisioning" || phase === "Terminating";
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: s.gap,
        height: s.h,
        padding: `0 ${s.px}px`,
        fontSize: s.fs,
        fontWeight: 500,
        color: meta.color,
        background: meta.bg,
        borderRadius: "var(--r-pill)",
        letterSpacing: "-0.005em",
        ...style,
      }}
    >
      {showDot ? (
        <span
          style={{
            width: s.dot,
            height: s.dot,
            borderRadius: 999,
            background: meta.color,
            animation: animated ? "dh-pulse-soft 1.6s ease-in-out infinite" : undefined,
            flexShrink: 0,
          }}
        />
      ) : (
        <Icon name={meta.icon} size={s.fs + 2} stroke={2} />
      )}
      {meta.label}
    </span>
  );
}
