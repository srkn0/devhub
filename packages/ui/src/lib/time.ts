// Time formatters ported from docs/design/devhub-dashboard/src/data.jsx.

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export function relTime(t: number | string | Date | null | undefined, now = Date.now()): string {
  if (!t) return "—";
  const ts = typeof t === "number" ? t : new Date(t).getTime();
  if (!Number.isFinite(ts)) return "—";
  const diff = Math.max(0, now - ts);
  if (diff < 45_000) return `${Math.floor(diff / 1000) || 1}s ago`;
  if (diff < 90 * MIN) return `${Math.floor(diff / MIN)}m ago`;
  if (diff < 36 * HOUR) return `${Math.floor(diff / HOUR)}h ago`;
  return `${Math.floor(diff / DAY)}d ago`;
}

export function absTime(t: number | string | Date | null | undefined): string {
  if (!t) return "—";
  const d = typeof t === "number" || t instanceof Date ? new Date(t) : new Date(t);
  if (!Number.isFinite(d.getTime())) return "—";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export const TIME = { MIN, HOUR, DAY };
