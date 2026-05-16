"use client";

import { useEffect, useState } from "react";

/**
 * Subscribe to a CSS media query. Returns whether the query currently matches.
 * SSR-safe: returns `false` before mount and updates on the client.
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || !("matchMedia" in window)) return;
    const mql = window.matchMedia(query);
    setMatches(mql.matches);
    const onChange = (e: MediaQueryListEvent) => setMatches(e.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);

  return matches;
}

/** True when viewport is narrower than the desktop threshold (1024 px). */
export function useIsNarrow(): boolean {
  return useMediaQuery("(max-width: 1023px)");
}

/** True when viewport is in phone range (< 640 px). */
export function useIsMobile(): boolean {
  return useMediaQuery("(max-width: 639px)");
}
