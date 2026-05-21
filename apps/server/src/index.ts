import prisma from "@devhub/db";
import { createContext } from "@devhub/api/context";
import { appRouter } from "@devhub/api/routers/index";
import { writeAudit } from "@devhub/api/lib/audit";
import { AUDIT_ACTIONS } from "@devhub/api/lib/audit-actions";
import { resolveTenant, TenantError } from "@devhub/api/lib/tenancy";
import { k8sAppsV1, k8sCustomObjects, k8sCoreV1, k8sLog } from "./k8s";
import { auth } from "@devhub/auth";
import { getActiveOrgId } from "@devhub/auth/types";
import { env } from "@devhub/env/server";
import { trpcServer } from "@hono/trpc-server";
import { initLogger } from "evlog";
import { createAuthMiddleware, type BetterAuthInstance } from "evlog/better-auth";
import { evlog, type EvlogVariables } from "evlog/hono";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { streamSSE } from "hono/streaming";
import { serve } from "@hono/node-server";
import { Writable } from "node:stream";

initLogger({
  env: { service: "devhub-server" },
});

const identifyUser = createAuthMiddleware(auth as BetterAuthInstance, {
  exclude: ["/api/auth/**"],
  maskEmail: true,
});

const app = new Hono<EvlogVariables>();

app.use(evlog());
app.use(
  secureHeaders(),
);
app.use(
  cors({
    origin: env.BETTER_AUTH_URL,
    credentials: true,
  }),
);
app.use("*", async (c, next) => {
  await identifyUser(c.get("log"), c.req.raw.headers, c.req.path);
  await next();
});

app.on(["POST", "GET"], "/api/auth/*", (c) => auth.handler(c.req.raw));

app.use(
  "/trpc/*",
  bodyLimit({ maxSize: 512 * 1024 }),
  trpcServer({
    router: appRouter,
    createContext: (_opts, context) => {
      return createContext({ context, k8sCustomObjects, k8sCoreV1, k8sAppsV1 });
    },
  }),
);

// RFC 1123 DNS label: lowercase alpha+digits+hyphens, 1-253 chars, no
// leading/trailing hyphen. Pod and container names both follow this format.
const K8S_NAME_RE = /^[a-z0-9](?:[-a-z0-9]{0,251}[a-z0-9])?$/;

const TENANT_ERROR_STATUS: Record<TenantError["code"], 400 | 403 | 404> = {
  BAD_REQUEST: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
};

// Per-user cap on concurrent SSE log streams. Each open stream pins a Node
// socket and a Kubernetes apiserver watch connection; this endpoint is a bare
// Hono route, so it never passes through the tRPC mutation rate-limiter and
// nothing else bounds it. The counter is in-memory (single-replica scope, like
// the tRPC limiter) — swap for Redis if the server is scaled out.
const MAX_LOG_STREAMS_PER_USER = parseInt(process.env.MAX_LOG_STREAMS_PER_USER ?? "5", 10);
const activeLogStreams = new Map<string, number>();

app.get("/api/logs/:pod", async (c) => {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session?.user) return c.text("Unauthorized", 401);

  // Single tenant-resolution call shared with the tRPC tenantProcedure.
  // Re-verifies membership on every log request — Better-Auth gates
  // setActive, but a removed member with a live session would still pass
  // without this defense.
  let tenant;
  try {
    tenant = await resolveTenant(session.user.id, getActiveOrgId(session));
  } catch (err) {
    if (err instanceof TenantError) return c.text(err.message, TENANT_ERROR_STATUS[err.code]);
    throw err;
  }
  const namespace = tenant.namespace;

  const pod = c.req.param("pod");
  if (!K8S_NAME_RE.test(pod)) return c.text("Invalid pod name", 400);

  const container = c.req.query("container") || "";
  if (container && !K8S_NAME_RE.test(container)) return c.text("Invalid container name", 400);

  const follow = c.req.query("follow") !== "0";
  const tailRaw = parseInt(c.req.query("tail") ?? "", 10);
  const tailLines = Math.max(1, Math.min(2000, Number.isFinite(tailRaw) ? tailRaw : 200));

  // Confirm the pod actually exists in this tenant's namespace AND was
  // created by devhub. The two known operator-set values are "devhub" (used
  // by the templates package for AppInstances) and "WorkspaceController"
  // (legacy label set by the workspace deployment helper). Rejecting any
  // other value blocks a user from inspecting unrelated workloads that
  // happen to share the namespace.
  const DEVHUB_MANAGED_BY = new Set(["devhub", "WorkspaceController"]);
  try {
    const { body } = await k8sCoreV1.readNamespacedPod(pod, namespace);
    const managed = body.metadata?.labels?.["app.kubernetes.io/managed-by"] ?? "";
    if (!DEVHUB_MANAGED_BY.has(managed)) return c.text("Pod not managed by devhub", 403);
  } catch (err: unknown) {
    const reason = (err as { body?: { reason?: string }; statusCode?: number })?.body?.reason;
    const code = (err as { statusCode?: number })?.statusCode;
    if (reason === "NotFound" || code === 404) return c.text("Pod not found", 404);
    return c.text("Failed to read pod", 500);
  }

  // Enforce the per-user concurrent-stream cap before opening anything. The
  // counter is incremented here and decremented exactly once in the stream
  // handler's finally block below.
  const streamUserId = session.user.id;
  const activeCount = activeLogStreams.get(streamUserId) ?? 0;
  if (activeCount >= MAX_LOG_STREAMS_PER_USER) {
    return c.text("Too many concurrent log streams", 429);
  }
  activeLogStreams.set(streamUserId, activeCount + 1);

  // Best-effort audit row. writeAudit swallows DB errors so a hiccup never
  // breaks the stream.
  void writeAudit({
    userId: session.user.id,
    organizationId: tenant.env.orgId,
    action: AUDIT_ACTIONS.instanceLogsRead,
    resourceId: pod,
    metadata: { envName: tenant.env.envName, container },
  });

  return streamSSE(
    c,
    async (stream) => {
      let buffer = "";
      let aborted = false;

      const writable = new Writable({
        write(chunk, _enc, cb) {
          if (aborted) return cb();
          buffer += chunk.toString("utf8");
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          Promise.all(lines.map((line) => stream.writeSSE({ data: line, event: "log" }))).then(
            () => cb(),
            (err) => cb(err),
          );
        },
      });

      let logRequest: { abort?: () => void } | undefined;
      try {
        logRequest = await k8sLog.log(namespace, pod, container, writable, {
          follow,
          tailLines,
          timestamps: false,
        });
        // Hold the SSE open until either the HTTP client disconnects or the
        // upstream log stream ends. No polling — both events resolve the
        // promise once.
        await new Promise<void>((resolve) => {
          const finish = () => {
            if (aborted) return;
            aborted = true;
            try {
              logRequest?.abort?.();
            } catch {
              /* ignore */
            }
            resolve();
          };
          stream.onAbort(finish);
          writable.once("finish", finish);
          writable.once("close", finish);
        });
      } catch (err) {
        // Log the full error server-side; only emit a generic event to the
        // client. K8s apiserver errors can include internal endpoint or
        // RBAC detail that has no business leaking to the browser.
        console.error("[logs] sse stream failed", {
          namespace,
          pod,
          container,
          err: (err as Error).message,
        });
        await stream.writeSSE({
          data: "[devhub] log stream ended unexpectedly — see server logs",
          event: "error",
        });
      } finally {
        // Release the per-user stream slot. Runs exactly once — whether the
        // stream ended cleanly, the client disconnected, or k8sLog.log threw.
        const remaining = (activeLogStreams.get(streamUserId) ?? 1) - 1;
        if (remaining <= 0) activeLogStreams.delete(streamUserId);
        else activeLogStreams.set(streamUserId, remaining);
      }
    },
    async (err, stream) => {
      // Explicit onError so a future internal throw can't accidentally leak
      // err.message to the browser through the default handler.
      console.error("[logs] streamSSE onError", { err: (err as Error).message });
      await stream.writeSSE({
        data: "[devhub] log stream ended unexpectedly — see server logs",
        event: "error",
      });
    },
  );
});

app.get("/", (c) => {
  return c.text("OK");
});

// Kubernetes liveness probe — confirms the process is up and Hono is
// responding. Intentionally has no DB / K8s API dependency: if those are
// down, restarting this pod won't fix them and we'd just get a CrashLoop.
app.get("/healthz", (c) => c.text("ok"));

// Kubernetes readiness probe — confirms downstream dependencies are
// reachable. A failure here removes the pod from Service endpoints without
// restarting it. We check Prisma (auth + audit + env metadata depend on it)
// and the K8s API (every tenant procedure hits it). Both checks have a tight
// per-call timeout so a slow upstream surfaces as not-ready instead of
// hanging the probe.
app.get("/readyz", async (c) => {
  const timeout = <T>(p: Promise<T>, ms: number) =>
    Promise.race([
      p,
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), ms)),
    ]);

  try {
    await timeout(prisma.$queryRaw`SELECT 1`, 2000);
  } catch (err) {
    console.error("[readyz] database check failed", { err: (err as Error).message });
    return c.json({ ok: false, check: "database" }, 503);
  }
  try {
    await timeout(k8sCoreV1.getAPIResources(), 2000);
  } catch (err) {
    console.error("[readyz] kubernetes check failed", { err: (err as Error).message });
    return c.json({ ok: false, check: "kubernetes" }, 503);
  }
  return c.json({ ok: true });
});

serve(
  {
    fetch: app.fetch,
    port: 3000,
  },
  (info) => {
    console.log(`Server is running on http://localhost:${info.port}`);
  },
);
