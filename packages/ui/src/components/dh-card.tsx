"use client";

import type {
  HTMLAttributes,
  KeyboardEventHandler,
  MouseEventHandler,
  ReactNode,
} from "react";

type DhCardCommonProps = {
  padding?: number | string;
  elevated?: boolean;
  interactive?: boolean;
  children?: ReactNode;
  onClick?: MouseEventHandler<HTMLDivElement>;
  onMouseEnter?: MouseEventHandler<HTMLDivElement>;
  onMouseLeave?: MouseEventHandler<HTMLDivElement>;
};

export type DhCardProps = DhCardCommonProps &
  Omit<HTMLAttributes<HTMLDivElement>, keyof DhCardCommonProps>;

/**
 * DhCard renders as a `<div>` always, even when interactive — many cards
 * embed their own action buttons (delete icons, dropdowns) and a nested
 * `<button>` is invalid HTML that React will scream about during hydration.
 *
 * When interactive, the div takes `role="button"`, `tabIndex={0}`, and an
 * Enter/Space key handler so keyboard users still get the action. Mouse and
 * screen-reader behavior matches a real button.
 */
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

  const handleEnter: MouseEventHandler<HTMLDivElement> = (e) => {
    if (isInteractive) e.currentTarget.style.borderColor = "var(--border-strong)";
    onMouseEnter?.(e);
  };
  const handleLeave: MouseEventHandler<HTMLDivElement> = (e) => {
    if (isInteractive) e.currentTarget.style.borderColor = "var(--border)";
    onMouseLeave?.(e);
  };
  const handleKeyDown: KeyboardEventHandler<HTMLDivElement> = (e) => {
    if (!isInteractive || !onClick) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      // Delegate to the element's native click() so React fires `onClick`
      // with a genuine MouseEvent — no KeyboardEvent→MouseEvent cast.
      e.currentTarget.click();
    }
  };

  return (
    <div
      role={isInteractive ? "button" : undefined}
      tabIndex={isInteractive ? 0 : undefined}
      onClick={onClick}
      onKeyDown={isInteractive ? handleKeyDown : undefined}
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
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
      {...rest}
    >
      {children}
    </div>
  );
}
