// List pods whose names match an object's prefix, and the containers each pod runs.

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

export async function listPodsForObject(
  ctx: Context,
  namespace: string,
  name: string,
): Promise<PodInfo[]> {
  let items: PodItem[];
  try {
    const { body } = await ctx.k8sCoreV1.listNamespacedPod(namespace);
    items = (body as unknown as { items: PodItem[] }).items ?? [];
  } catch {
    return [];
  }
  return items
    .filter((p) => {
      const n = p.metadata?.name ?? "";
      return n === name || n.startsWith(`${name}-`);
    })
    .map((p) => ({
      name: p.metadata?.name ?? "",
      phase: p.status?.phase ?? "Unknown",
      containers: (p.spec?.containers ?? []).map((c) => c.name),
      startedAt: p.metadata?.creationTimestamp ?? "",
    }));
}
