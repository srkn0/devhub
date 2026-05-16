import prisma from "@devhub/db";
import { createContext } from "@devhub/api/context";
import { appRouter } from "@devhub/api/routers/index";
import { k8sAppsV1, k8sCustomObjects, k8sCoreV1, k8sLog } from "./k8s";
import { auth } from "@devhub/auth";
import { env } from "@devhub/env/server";
import { trpcServer } from "@hono/trpc-server";
import { initLogger } from "evlog";
import { createAuthMiddleware, type BetterAuthInstance } from "evlog/better-auth";
import { evlog, type EvlogVariables } from "evlog/hono";
import { Hono } from "hono";
import { cors } from "hono/cors";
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
app.use("*", async (c, next) => {
  await identifyUser(c.get("log"), c.req.raw.headers, c.req.path);
  await next();
});

app.use(
  "/*",
  cors({
    origin: env.CORS_ORIGIN,
    allowMethods: ["GET", "POST", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
    credentials: true,
  }),
);

app.on(["POST", "GET"], "/api/auth/*", (c) => auth.handler(c.req.raw));

app.use(
  "/trpc/*",
  trpcServer({
    router: appRouter,
    createContext: (_opts, context) => {
      return createContext({ context, k8sCustomObjects, k8sCoreV1, k8sAppsV1 });
    },
  }),
);

app.get("/api/logs/:pod", async (c) => {
  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session?.user) return c.text("Unauthorized", 401);

  const orgId = (session.session as { activeOrganizationId?: string }).activeOrganizationId;
  if (!orgId) return c.text("No active environment", 400);

  const envRow = await prisma.environment.findUnique({ where: { orgId } });
  if (!envRow) return c.text("Active environment not found", 404);
  const namespace = `devhub-${envRow.envName}`;
  const pod = c.req.param("pod");

  const container = c.req.query("container") || "";
  const follow = c.req.query("follow") !== "0";
  const tailLines = Math.max(1, Math.min(2000, parseInt(c.req.query("tail") || "200", 10)));

  return streamSSE(c, async (stream) => {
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
      stream.onAbort(() => {
        aborted = true;
        try {
          logRequest?.abort?.();
        } catch {
          /* ignore */
        }
      });

      // Keep the SSE open until the client aborts (or until the underlying
      // log stream ends — Writable doesn't easily signal that, so the
      // request close from the client is the canonical end).
      await new Promise<void>((resolve) => {
        const interval = setInterval(() => {
          if (aborted) {
            clearInterval(interval);
            resolve();
          }
        }, 1000);
      });
    } catch (err) {
      await stream.writeSSE({
        data: `[devhub] error: ${(err as Error).message}`,
        event: "error",
      });
    }
  });
});

app.get("/", (c) => {
  return c.text("OK");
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
