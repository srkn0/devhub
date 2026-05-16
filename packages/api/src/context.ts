import { auth } from "@devhub/auth";
import type { AppsV1Api, CustomObjectsApi, CoreV1Api } from "@kubernetes/client-node";
import type { RequestLogger } from "evlog";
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
  // The Hono evlog middleware attaches a per-request RequestLogger to
  // `c.get("log")`. We pull it into tRPC ctx so the procedure logging
  // middleware can enrich the wide event with the procedure name + duration.
  const log = context.get("log") as RequestLogger | undefined;
  return {
    auth: null,
    session,
    log,
    k8sCustomObjects,
    k8sCoreV1,
    k8sAppsV1,
  };
}

export type Context = Awaited<ReturnType<typeof createContext>>;
