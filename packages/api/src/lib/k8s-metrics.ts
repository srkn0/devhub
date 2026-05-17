// Read pod metrics from metrics.k8s.io for pods owned by a workload.
// Returns null when metrics-server is not installed in the cluster.

import type { Context } from "../context";

export interface PodMetricsSummary {
  cpuMilli: number;
  memoryBytes: number;
  podCount: number;
}

interface RawPodMetrics {
  metadata: { name?: string; namespace?: string };
  containers: Array<{ name: string; usage: { cpu?: string; memory?: string } }>;
}

interface RawPodMetricsList {
  items: RawPodMetrics[];
}

const METRICS_GROUP = "metrics.k8s.io";
const METRICS_VERSION = "v1beta1";
const METRICS_PLURAL = "pods";

/**
 * Read pod metrics scoped to a label selector. metrics.k8s.io supports
 * `labelSelector` on its list endpoint just like core/v1 does — the
 * underlying CustomObjectsApi takes selectors via `_labelSelector`.
 */
export async function readPodMetrics(
  ctx: Context,
  namespace: string,
  _name: string,
  labelSelector: string,
): Promise<PodMetricsSummary | null> {
  let items: RawPodMetrics[];
  try {
    // CustomObjectsApi.listNamespacedCustomObject signature:
    //   (group, version, namespace, plural, pretty, allowWatchBookmarks,
    //    _continue, fieldSelector, labelSelector, limit, resourceVersion, ...)
    const { body } = await ctx.k8sCustomObjects.listNamespacedCustomObject(
      METRICS_GROUP,
      METRICS_VERSION,
      namespace,
      METRICS_PLURAL,
      undefined,
      undefined,
      undefined,
      undefined,
      labelSelector,
    );
    items = (body as unknown as RawPodMetricsList).items ?? [];
  } catch (err: unknown) {
    const e = err as { statusCode?: number; body?: { reason?: string } };
    if (e.statusCode === 404 || e.body?.reason === "NotFound") return null;
    return null;
  }

  if (items.length === 0) return null;

  let cpuMilli = 0;
  let memoryBytes = 0;
  for (const pod of items) {
    for (const c of pod.containers) {
      cpuMilli += parseCpuToMilli(c.usage?.cpu ?? "0");
      memoryBytes += parseMemoryToBytes(c.usage?.memory ?? "0");
    }
  }
  return { cpuMilli, memoryBytes, podCount: items.length };
}

function parseCpuToMilli(value: string): number {
  if (!value) return 0;
  // "5m" = 5; "100m" = 100; "1" = 1000; "1500u" = 1.5 (round); "1n" = effectively 0
  if (value.endsWith("n")) return Math.round(parseInt(value, 10) / 1_000_000);
  if (value.endsWith("u")) return Math.round(parseInt(value, 10) / 1_000);
  if (value.endsWith("m")) return parseInt(value, 10);
  return Math.round(parseFloat(value) * 1000);
}

function parseMemoryToBytes(value: string): number {
  if (!value) return 0;
  const m = value.match(/^(\d+(?:\.\d+)?)\s*([A-Za-z]*)$/);
  if (!m) return 0;
  const n = parseFloat(m[1] ?? "0");
  const suf = m[2] ?? "";
  const mult: Record<string, number> = {
    "": 1,
    Ki: 1024,
    Mi: 1024 ** 2,
    Gi: 1024 ** 3,
    Ti: 1024 ** 4,
    K: 1000,
    M: 1000 ** 2,
    G: 1000 ** 3,
    T: 1000 ** 4,
  };
  return Math.round(n * (mult[suf] ?? 1));
}

export function formatCpuMilli(milli: number): string {
  if (milli >= 1000) return `${(milli / 1000).toFixed(2)} CPU`;
  return `${milli}m`;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KiB`;
  return `${bytes} B`;
}
