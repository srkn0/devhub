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

interface PodNameItem {
  metadata?: { name?: string };
}

function toIso(t: K8sTime): string {
  if (!t) return "";
  if (t instanceof Date) return t.toISOString();
  return String(t);
}

function bestTime(e: K8sEventItem): string {
  return toIso(e.lastTimestamp) || toIso(e.eventTime) || toIso(e.metadata?.creationTimestamp);
}

/**
 * Read recent events involving a workload (the Deployment itself, its
 * ReplicaSets, and its Pods). Pod names are discovered via the workload's
 * label selector — that's the precise scoping. Events on the workload
 * Deployment object itself are matched by exact name. ReplicaSet events are
 * matched by the `<workload>-<hash>` pattern that the Deployment controller
 * generates (with no further dashes); this avoids false positives from
 * sibling workloads whose names share a prefix.
 */
export async function readObjectEvents(
  ctx: Context,
  namespace: string,
  name: string,
  labelSelector: string,
  limit = 50,
): Promise<ObjectEvent[]> {
  // Pod names owned by this workload — used for exact-match filtering below.
  let podNames: Set<string> = new Set();
  try {
    const { body } = await ctx.k8sCoreV1.listNamespacedPod(
      namespace,
      undefined,
      undefined,
      undefined,
      undefined,
      labelSelector,
    );
    const items = (body as unknown as { items: PodNameItem[] }).items ?? [];
    podNames = new Set(items.map((p) => p.metadata?.name).filter((n): n is string => !!n));
  } catch {
    // Fall through with an empty set; we'll still pick up Deployment-level
    // events keyed on the workload name itself.
  }

  let items: K8sEventItem[];
  try {
    const { body } = await ctx.k8sCoreV1.listNamespacedEvent(namespace);
    items = (body as unknown as { items: K8sEventItem[] }).items ?? [];
  } catch {
    return [];
  }

  // A ReplicaSet created by a Deployment is named `<deployment>-<rs-hash>`
  // where the hash is a single dash-free segment. We use this pattern to
  // pick up RS-level events without leaking events from sibling workloads
  // whose names also start with `<deployment>-`.
  const rsPattern = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-[a-z0-9]+$`);

  const filtered = items.filter((e) => {
    const involved = e.involvedObject?.name ?? "";
    if (!involved) return false;
    if (involved === name) return true; // Deployment / parent object
    if (podNames.has(involved)) return true; // pods we own
    return rsPattern.test(involved); // single-segment hash = ReplicaSet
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
