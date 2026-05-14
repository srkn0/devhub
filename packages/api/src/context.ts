import { auth } from "@devhub/auth";
import type { CustomObjectsApi, CoreV1Api } from "@kubernetes/client-node";
import type { Context as HonoContext } from "hono";

export type CreateContextOptions = {
  context: HonoContext;
  k8sCustomObjects: CustomObjectsApi;
  k8sCoreV1: CoreV1Api;
};

// Minimal header-reading interface — avoids undici-types reference in emitted declarations
export type RequestHeaders = {
  get(name: string): string | null;
};

export async function createContext({ context, k8sCustomObjects, k8sCoreV1 }: CreateContextOptions) {
  const session = await auth.api.getSession({
    headers: context.req.raw.headers,
  });
  return {
    auth: null,
    session,
    k8sCustomObjects,
    k8sCoreV1,
    // Raw request headers — lets routers read x-organization-id for CLI/API-key callers
    requestHeaders: context.req.raw.headers as RequestHeaders,
  };
}

export type Context = Awaited<ReturnType<typeof createContext>>;
