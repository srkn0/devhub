"use client";

import type { CSSProperties, InputHTMLAttributes, ReactNode } from "react";

const SIZE_MAP = {
  sm: { h: 30, fs: 12, px: 9 },
  md: { h: 36, fs: 13, px: 11 },
  lg: { h: 42, fs: 14, px: 13 },
} as const;

export interface DhInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "size" | "onChange" | "prefix"> {
  value?: string;
  onChange?: (next: string) => void;
  prefix?: ReactNode;
  suffix?: ReactNode;
  mono?: boolean;
  size?: keyof typeof SIZE_MAP;
  containerStyle?: CSSProperties;
  error?: boolean;
}

export function DhInput({
  value,
  onChange,
  prefix,
  suffix,
  mono,
  size = "md",
  containerStyle,
  error,
  style,
  type = "text",
  ...rest
}: DhInputProps) {
  const s = SIZE_MAP[size];
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        height: s.h,
        padding: `0 ${s.px}px`,
        gap: 8,
        background: "var(--bg-elev)",
        border: `1px solid ${error ? "var(--status-failed)" : "var(--border)"}`,
        borderRadius: "var(--r-2)",
        transition: "border-color 120ms ease, box-shadow 120ms ease",
        ...containerStyle,
      }}
    >
      {prefix && <span style={{ color: "var(--fg-subtle)", display: "inline-flex" }}>{prefix}</span>}
      <input
        value={value}
        onChange={(e) => onChange?.(e.target.value)}
        type={type}
        style={{
          border: 0,
          outline: 0,
          background: "transparent",
          flex: 1,
          width: "100%",
          fontSize: s.fs,
          color: "var(--fg)",
          fontFamily: mono ? "var(--font-mono)" : "inherit",
          ...style,
        }}
        {...rest}
      />
      {suffix && <span style={{ color: "var(--fg-subtle)", display: "inline-flex" }}>{suffix}</span>}
    </div>
  );
}
