import { auth } from "@devhub/auth";
import type { AppsV1Api, CustomObjectsApi, CoreV1Api } from "@kubernetes/client-node";
import type { Context as HonoContext } from "hono";

export type CreateContextOptions = {
  context: HonoContext;
  k8sCustomObjects: CustomObjectsApi;
  k8sCoreV1: CoreV1Api;
  k8sAppsV1: AppsV1Api;
};

export async function createContext({
  context,
  k8sCustomObjects,
  k8sCoreV1,
  k8sAppsV1,
}: CreateContextOptions) {
  const session = await auth.api.getSession({
    headers: context.req.raw.headers,
  });
  return {
    auth: null,
    session,
    k8sCustomObjects,
    k8sCoreV1,
    k8sAppsV1,
  };
}

export type Context = Awaited<ReturnType<typeof createContext>>;
