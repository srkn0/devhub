import * as k8s from "@kubernetes/client-node";

const kc = new k8s.KubeConfig();

if (process.env.KUBERNETES_SERVICE_HOST) {
  kc.loadFromCluster();
} else {
  kc.loadFromDefault();
}

export const k8sCustomObjects = kc.makeApiClient(k8s.CustomObjectsApi);
export const k8sCoreV1 = kc.makeApiClient(k8s.CoreV1Api);
export const k8sAppsV1 = kc.makeApiClient(k8s.AppsV1Api);
export const k8sLog = new k8s.Log(kc);
export const k8sConfig = kc;
