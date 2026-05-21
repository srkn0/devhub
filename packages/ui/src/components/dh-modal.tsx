"use client";

import { type ReactNode, useEffect, useId, useRef } from "react";

import { useModalA11y } from "../hooks/use-modal-a11y";
import { DhIconButton } from "./dh-button";

export interface DhModalProps {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  width?: number | string;
}

export function DhModal({ open, onClose, title, children, footer, width = 480 }: DhModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  // Focus trap, initial focus, focus restoration and body scroll lock — all
  // gated on `open` so the hook is a no-op while the modal is closed.
  useModalA11y(dialogRef, open);

  // Close on Escape. The listener is only attached while the modal is open;
  // the hook itself runs unconditionally to satisfy the rules of hooks.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.45)",
        backdropFilter: "blur(2px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 100,
        animation: "dh-fade-in 140ms ease-out",
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        // tabIndex={-1} makes the dialog itself a focus target so useModalA11y
        // can land focus here when the dialog has no focusable children.
        tabIndex={-1}
        {...(title ? { "aria-labelledby": titleId } : {})}
        onClick={(e) => e.stopPropagation()}
        style={{
          background: "var(--bg-elev)",
          border: "1px solid var(--border)",
          borderRadius: "var(--r-4)",
          boxShadow: "var(--shadow-3)",
          width,
          maxWidth: "92%",
          maxHeight: "92%",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        {title && (
          <div
            style={{
              padding: "16px 18px 12px",
              borderBottom: "1px solid var(--border)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <h3
              id={titleId}
              style={{ margin: 0, fontSize: 15, fontWeight: 600, letterSpacing: "-0.01em" }}
            >
              {title}
            </h3>
            <DhIconButton name="close" onClick={onClose} title="Close" />
          </div>
        )}
        <div style={{ padding: 18, overflow: "auto", flex: 1 }}>{children}</div>
        {footer && (
          <div
            style={{
              padding: "12px 18px",
              borderTop: "1px solid var(--border)",
              display: "flex",
              justifyContent: "flex-end",
              gap: 8,
              background: "var(--bg-sunken)",
            }}
          >
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
