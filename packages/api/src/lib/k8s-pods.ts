// List pods belonging to a workload via Kubernetes label selectors.

import type { Context } from "../context";

export interface PodInfo {
  name: string;
  phase: string;
  containers: string[];
  startedAt: string;
}

interface PodItem {
  metadata: { name?: string; creationTimestamp?: string };
  status?: { phase?: string };
  spec?: { containers?: Array<{ name: string }> };
}

/**
 * List pods for a workload using its label selector. Returning the API call
 * itself is server-side scoped, so a sibling workload with a name that shares
 * a prefix (e.g. `pg-api` next to `pg`) cannot leak into the result.
 */
export async function listPodsForObject(
  ctx: Context,
  namespace: string,
  _name: string,
  labelSelector: string,
): Promise<PodInfo[]> {
  let items: PodItem[];
  try {
    // The kubernetes client's listNamespacedPod signature accepts
    // (namespace, pretty, allowWatchBookmarks, _continue, fieldSelector, labelSelector, ...)
    const { body } = await ctx.k8sCoreV1.listNamespacedPod(
      namespace,
      undefined,
      undefined,
      undefined,
      undefined,
      labelSelector,
    );
    items = (body as unknown as { items: PodItem[] }).items ?? [];
  } catch {
    return [];
  }
  return items.map((p) => ({
    name: p.metadata?.name ?? "",
    phase: p.status?.phase ?? "Unknown",
    containers: (p.spec?.containers ?? []).map((c) => c.name),
    startedAt: p.metadata?.creationTimestamp ?? "",
  }));
}
