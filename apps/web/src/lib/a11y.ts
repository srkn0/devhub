import type { KeyboardEvent } from "react";

// Adapter so a `<tr>` or `<div>` styled as a button can be activated with
// Enter or Space the way a real <button> would be. Pair with role="button"
// + tabIndex={0} on the element.
export function onActivateKey<T extends HTMLElement>(
  handler: () => void,
): (e: KeyboardEvent<T>) => void {
  return (e) => {
    if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
      e.preventDefault();
      handler();
    }
  };
}
