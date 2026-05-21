"use client";

import { type RefObject, useEffect } from "react";

/**
 * Selector matching the elements considered tabbable inside a modal. Covers
 * the common interactive elements; `[tabindex="-1"]` is deliberately excluded
 * so programmatically-focusable-but-not-tabbable nodes don't trap Tab.
 */
const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

function focusableWithin(container: HTMLElement): HTMLElement[] {
  // `offsetParent === null` filters out display:none nodes so we don't try to
  // focus something invisible (e.g. a collapsed section of the dialog).
  return Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
  ).filter((el) => el.offsetParent !== null || el === document.activeElement);
}

/**
 * Modal accessibility behaviors, extracted so both `DhModal` and the hand-rolled
 * `CmdK` palette share one implementation. While `active` is true it:
 *
 *  - traps Tab / Shift+Tab focus inside `containerRef` (wrapping at the ends),
 *  - moves focus into the dialog on open (first focusable element, else the
 *    container itself — requires the container to be focusable, e.g. tabIndex=-1),
 *  - restores focus to whatever was focused before open when it deactivates,
 *  - locks `document.body` scroll for the duration.
 *
 * The hook runs unconditionally (rules of hooks); pass `active=false` to make it
 * a no-op. `skipInitialFocus` lets a consumer that manages its own initial
 * focus (e.g. an `autoFocus` search input) opt out of the focus-on-open step.
 */
export function useModalA11y(
  containerRef: RefObject<HTMLElement | null>,
  active: boolean,
  skipInitialFocus = false,
): void {
  // Focus restoration: capture the pre-open active element, restore on close.
  useEffect(() => {
    if (!active) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    return () => {
      // The element may have been unmounted while the modal was open; the
      // optional chain and isConnected guard keep this safe.
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
    };
  }, [active]);

  // Initial focus: move focus into the dialog once it is mounted.
  useEffect(() => {
    if (!active || skipInitialFocus) return;
    const container = containerRef.current;
    if (!container) return;
    const first = focusableWithin(container)[0];
    (first ?? container).focus();
  }, [active, skipInitialFocus, containerRef]);

  // Body scroll lock.
  useEffect(() => {
    if (!active) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [active]);

  // Focus trap: keep Tab cycling within the dialog.
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const container = containerRef.current;
      if (!container) return;
      const focusable = focusableWithin(container);
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) {
        // Nothing to tab to — keep focus pinned on the container.
        e.preventDefault();
        container.focus();
        return;
      }
      const activeEl = document.activeElement;
      if (e.shiftKey) {
        if (activeEl === first || !container.contains(activeEl)) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (activeEl === last || !container.contains(activeEl)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [active, containerRef]);
}
