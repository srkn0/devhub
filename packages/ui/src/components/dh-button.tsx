"use client";

import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from "react";

import { Icon, type IconName } from "./icon";

type Variant = "default" | "primary" | "ghost" | "soft" | "danger";
type Size = "sm" | "md" | "lg" | "xl";

const SIZE_MAP: Record<Size, { h: number; px: number; fs: number; gap: number; icon: number }> = {
  sm: { h: 28, px: 10, fs: 12, gap: 6, icon: 14 },
  md: { h: 34, px: 12, fs: 13, gap: 7, icon: 15 },
  lg: { h: 40, px: 16, fs: 14, gap: 8, icon: 16 },
  xl: { h: 48, px: 20, fs: 15, gap: 10, icon: 18 },
};

const BG: Record<Variant, string> = {
  default: "var(--bg-elev)",
  primary: "var(--accent)",
  ghost: "transparent",
  soft: "var(--accent-soft)",
  danger: "var(--status-failed-bg)",
};
const FG: Record<Variant, string> = {
  default: "var(--fg)",
  primary: "var(--accent-fg)",
  ghost: "var(--fg)",
  soft: "var(--accent)",
  danger: "var(--status-failed)",
};
const BORDER: Record<Variant, string> = {
  default: "1px solid var(--border)",
  primary: "1px solid transparent",
  ghost: "1px solid transparent",
  soft: "1px solid transparent",
  danger: "1px solid var(--status-failed-bg)",
};

export interface DhButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "color"> {
  variant?: Variant;
  size?: Size;
  icon?: IconName | string;
  iconRight?: IconName | string;
  fullWidth?: boolean;
  children?: ReactNode;
}

export function DhButton({
  children,
  variant = "default",
  size = "md",
  icon,
  iconRight,
  fullWidth,
  style,
  disabled,
  type = "button",
  onMouseEnter,
  onMouseLeave,
  ...rest
}: DhButtonProps) {
  const s = SIZE_MAP[size];
  const baseBg = BG[variant];
  return (
    <button
      type={type}
      disabled={disabled}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        gap: s.gap,
        height: s.h,
        padding: `0 ${s.px}px`,
        fontSize: s.fs,
        fontWeight: 500,
        background: baseBg,
        color: FG[variant],
        border: BORDER[variant],
        borderRadius: "var(--r-2)",
        cursor: disabled ? "not-allowed" : "pointer",
        opacity: disabled ? 0.55 : 1,
        whiteSpace: "nowrap",
        letterSpacing: "-0.005em",
        width: fullWidth ? "100%" : undefined,
        transition: "background 120ms ease, border-color 120ms ease, transform 80ms ease",
        ...style,
      }}
      onMouseEnter={(e) => {
        if (!disabled) {
          if (variant === "default" || variant === "ghost") e.currentTarget.style.background = "var(--bg-hover)";
          if (variant === "primary") e.currentTarget.style.background = "var(--accent-hover)";
        }
        onMouseEnter?.(e);
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.background = baseBg;
        onMouseLeave?.(e);
      }}
      {...rest}
    >
      {icon && <Icon name={icon} size={s.icon} />}
      {children}
      {iconRight && <Icon name={iconRight} size={s.icon} />}
    </button>
  );
}

interface DhIconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "color"> {
  name: IconName | string;
  size?: "sm" | "md" | "lg";
  variant?: "ghost" | "soft" | "outline";
  active?: boolean;
}

export function DhIconButton({
  name,
  size = "md",
  variant = "ghost",
  active,
  style,
  onMouseEnter,
  onMouseLeave,
  title,
  ...rest
}: DhIconButtonProps) {
  const dims = { sm: { box: 26, icon: 14 }, md: { box: 32, icon: 16 }, lg: { box: 38, icon: 18 } }[size];
  const bg: CSSProperties["background"] = active
    ? "var(--bg-active)"
    : variant === "soft"
      ? "var(--bg-sunken)"
      : "transparent";
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      style={{
        width: dims.box,
        height: dims.box,
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        borderRadius: "var(--r-2)",
        color: "var(--fg-muted)",
        background: bg,
        border: variant === "outline" ? "1px solid var(--border)" : "1px solid transparent",
        cursor: "pointer",
        transition: "background 120ms ease, color 120ms ease",
        ...style,
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.background = "var(--bg-hover)";
        e.currentTarget.style.color = "var(--fg)";
        onMouseEnter?.(e);
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.background = bg as string;
        e.currentTarget.style.color = "var(--fg-muted)";
        onMouseLeave?.(e);
      }}
      {...rest}
    >
      <Icon name={name} size={dims.icon} />
    </button>
  );
}
