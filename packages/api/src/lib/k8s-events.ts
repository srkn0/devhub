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

interface K8sEventItem {
  type?: string;
  reason?: string;
  message?: string;
  count?: number;
  firstTimestamp?: string;
  lastTimestamp?: string;
  eventTime?: string;
  metadata?: { creationTimestamp?: string };
  involvedObject?: { kind?: string; name?: string };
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

  filtered.sort((a, b) => {
    const ta = a.lastTimestamp || a.eventTime || a.metadata?.creationTimestamp || "";
    const tb = b.lastTimestamp || b.eventTime || b.metadata?.creationTimestamp || "";
    return tb.localeCompare(ta);
  });

  return filtered.slice(0, limit).map((e) => ({
    type: e.type ?? "Normal",
    reason: e.reason ?? "",
    message: e.message ?? "",
    count: e.count ?? 1,
    firstAt: e.firstTimestamp || e.eventTime || e.metadata?.creationTimestamp || "",
    lastAt: e.lastTimestamp || e.eventTime || e.metadata?.creationTimestamp || "",
    involvedKind: e.involvedObject?.kind ?? "",
    involvedName: e.involvedObject?.name ?? "",
  }));
}
