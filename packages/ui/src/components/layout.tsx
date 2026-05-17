"use client";

import type { CSSProperties, HTMLAttributes, ReactNode } from "react";

type Align = "start" | "center" | "end" | "stretch" | "baseline";
type Justify = "start" | "center" | "end" | "between" | "around" | "evenly";

const ALIGN_MAP: Record<Align, CSSProperties["alignItems"]> = {
  start: "flex-start",
  center: "center",
  end: "flex-end",
  stretch: "stretch",
  baseline: "baseline",
};

const JUSTIFY_MAP: Record<Justify, CSSProperties["justifyContent"]> = {
  start: "flex-start",
  center: "center",
  end: "flex-end",
  between: "space-between",
  around: "space-around",
  evenly: "space-evenly",
};

interface CommonProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  children?: ReactNode;
  /** CSS gap in pixels. */
  gap?: number;
}

interface StackProps extends CommonProps {
  /** Cross-axis alignment for stacked children. Default: stretch. */
  align?: Align;
}

/**
 * Vertical flex container. Replaces the
 * `display: "flex", flexDirection: "column", gap: N` blocks that appear
 * dozens of times across the web app.
 */
export function Stack({ gap = 12, align, children, style, ...rest }: StackProps) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap,
        ...(align ? { alignItems: ALIGN_MAP[align] } : {}),
        ...style,
      }}
      {...rest}
    >
      {children}
    </div>
  );
}

interface RowProps extends CommonProps {
  /** Cross-axis alignment. Default: stretch. */
  align?: Align;
  /** Main-axis alignment. Default: start. */
  justify?: Justify;
  /** Wrap children onto new lines when they overflow. */
  wrap?: boolean;
}

/**
 * Horizontal flex container. Replaces
 * `display: "flex", alignItems: ..., gap: N` blocks.
 */
export function Row({ gap = 8, align = "center", justify, wrap, children, style, ...rest }: RowProps) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: ALIGN_MAP[align],
        ...(justify ? { justifyContent: JUSTIFY_MAP[justify] } : {}),
        ...(wrap ? { flexWrap: "wrap" } : {}),
        gap,
        ...style,
      }}
      {...rest}
    >
      {children}
    </div>
  );
}

interface GridProps extends CommonProps {
  /**
   * Either a fixed column count or an explicit `grid-template-columns`
   * string for non-uniform layouts (e.g. "minmax(0, 1.45fr) minmax(0, 1fr)").
   */
  cols?: number | string;
}

/**
 * CSS grid container. Equal-width columns by default; pass `cols={"…"}` as
 * a string for a custom template.
 */
export function Grid({ cols = 2, gap = 12, children, style, ...rest }: GridProps) {
  const template =
    typeof cols === "number" ? `repeat(${cols}, minmax(0, 1fr))` : cols;
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: template,
        gap,
        ...style,
      }}
      {...rest}
    >
      {children}
    </div>
  );
}

interface KeyValueRowProps {
  label: string;
  /** Render the value in monospace (e.g. URLs, ids, container names). */
  mono?: boolean;
  /** Minimum width reserved for the label column, in pixels. Default 80. */
  labelWidth?: number;
  children: ReactNode;
}

/**
 * Label + value row used heavily on detail pages. Encapsulates the
 * uppercase-tracked-out label, the fixed-width label column, and the
 * mono-or-sans value styling so callers don't reimplement it.
 */
export function KeyValueRow({ label, mono, labelWidth = 80, children }: KeyValueRowProps) {
  return (
    <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
      <span
        style={{
          fontSize: 11,
          color: "var(--fg-subtle)",
          fontWeight: 600,
          textTransform: "uppercase",
          letterSpacing: "0.06em",
          minWidth: labelWidth,
        }}
      >
        {label}
      </span>
      <div
        style={{
          flex: 1,
          minWidth: 0,
          fontFamily: mono ? "var(--font-mono)" : undefined,
          color: "var(--fg)",
          fontSize: 13,
          lineHeight: 1.45,
        }}
      >
        {children}
      </div>
    </div>
  );
}
