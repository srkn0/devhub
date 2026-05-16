"use client";

import type { HTMLAttributes, ReactNode } from "react";

export interface DhCardProps extends HTMLAttributes<HTMLDivElement> {
  padding?: number | string;
  elevated?: boolean;
  interactive?: boolean;
  children?: ReactNode;
}

export function DhCard({
  children,
  padding = 16,
  elevated,
  interactive,
  style,
  onMouseEnter,
  onMouseLeave,
  onClick,
  ...rest
}: DhCardProps) {
  const isInteractive = interactive || !!onClick;
  return (
    <div
      onClick={onClick}
      style={{
        background: "var(--bg-elev)",
        border: "1px solid var(--border)",
        borderRadius: "var(--r-3)",
        padding,
        boxShadow: elevated ? "var(--shadow-1)" : "none",
        cursor: isInteractive ? "pointer" : "default",
        transition: "border-color 140ms ease, background 140ms ease, transform 140ms ease",
        ...style,
      }}
      onMouseEnter={(e) => {
        if (isInteractive) e.currentTarget.style.borderColor = "var(--border-strong)";
        onMouseEnter?.(e);
      }}
      onMouseLeave={(e) => {
        if (isInteractive) e.currentTarget.style.borderColor = "var(--border)";
        onMouseLeave?.(e);
      }}
      {...rest}
    >
      {children}
    </div>
  );
}
