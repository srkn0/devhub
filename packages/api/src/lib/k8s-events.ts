// Read recent K8s events for an object and the pods owned by it.
// The Deployment-owned pods are named "<name>-<rs>-<hash>" by default,
// so a prefix match catches them too.

import type { Context } from "../context";

export interface ObjectEvent {
  type: string;
  reason: string;
  message: string;
  count: number;
  firstAt: string;
  lastAt: string;
  involvedKind: string;
  involvedName: string;
}

// @kubernetes/client-node deserializes timestamps as Date instances even
// though the API returns ISO strings — depending on plugin versions you can
// also see strings here. Normalize before sorting / returning.
type K8sTime = string | Date | undefined | null;

interface K8sEventItem {
  type?: string;
  reason?: string;
  message?: string;
  count?: number;
  firstTimestamp?: K8sTime;
  lastTimestamp?: K8sTime;
  eventTime?: K8sTime;
  metadata?: { creationTimestamp?: K8sTime };
  involvedObject?: { kind?: string; name?: string };
}

function toIso(t: K8sTime): string {
  if (!t) return "";
  if (t instanceof Date) return t.toISOString();
  return String(t);
}

function bestTime(e: K8sEventItem): string {
  return toIso(e.lastTimestamp) || toIso(e.eventTime) || toIso(e.metadata?.creationTimestamp);
}

export async function readObjectEvents(
  ctx: Context,
  namespace: string,
  name: string,
  limit = 50,
): Promise<ObjectEvent[]> {
  let items: K8sEventItem[];
  try {
    const { body } = await ctx.k8sCoreV1.listNamespacedEvent(namespace);
    items = (body as unknown as { items: K8sEventItem[] }).items ?? [];
  } catch {
    return [];
  }

  const filtered = items.filter((e) => {
    const n = e.involvedObject?.name ?? "";
    return n === name || n.startsWith(`${name}-`);
  });

  filtered.sort((a, b) => bestTime(b).localeCompare(bestTime(a)));

  return filtered.slice(0, limit).map((e) => ({
    type: e.type ?? "Normal",
    reason: e.reason ?? "",
    message: e.message ?? "",
    count: e.count ?? 1,
    firstAt: toIso(e.firstTimestamp) || toIso(e.eventTime) || toIso(e.metadata?.creationTimestamp),
    lastAt: bestTime(e),
    involvedKind: e.involvedObject?.kind ?? "",
    involvedName: e.involvedObject?.name ?? "",
  }));
}
