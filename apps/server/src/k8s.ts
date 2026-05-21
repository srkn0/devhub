import * as k8s from "@kubernetes/client-node";
import { env } from "@devhub/env/server";

const kc = new k8s.KubeConfig();

if (process.env.KUBERNETES_SERVICE_HOST) {
  kc.loadFromCluster();
} else {
  kc.loadFromDefault();
}

// Per-request timeout (ms) applied to every K8s API call. Without this a
// wedged kube-apiserver can pin tRPC handlers forever and exhaust the
// Node HTTP agent's connection pool. The request library reads `timeout`
// as a socket timeout — covering both connect and read.
const K8S_REQUEST_TIMEOUT_MS = env.K8S_REQUEST_TIMEOUT_MS;

function withTimeout<T extends { addInterceptor: (i: k8s.Interceptor) => void }>(api: T): T {
  api.addInterceptor((opts) => {
    if (opts.timeout === undefined) {
      opts.timeout = K8S_REQUEST_TIMEOUT_MS;
    }
  });
  return api;
}

export const k8sCustomObjects = withTimeout(kc.makeApiClient(k8s.CustomObjectsApi));
export const k8sCoreV1 = withTimeout(kc.makeApiClient(k8s.CoreV1Api));
export const k8sAppsV1 = withTimeout(kc.makeApiClient(k8s.AppsV1Api));
// k8sLog uses a long-lived streaming connection; the timeout above would
// terminate the stream prematurely. Stream lifecycle is managed by the
// SSE handler in index.ts via abort signals.
export const k8sLog = new k8s.Log(kc);
export const k8sConfig = kc;
