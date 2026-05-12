// apps/server/src/routes/portforward.ts
import { auth } from "@devhub/auth";
import type { ServerType } from "@hono/node-server";
import * as k8s from "@kubernetes/client-node";
import type { IncomingMessage } from "http";
import type { Duplex } from "stream";
import { createWebSocketStream, WebSocket, WebSocketServer } from "ws";

const kc = new k8s.KubeConfig();
if (process.env.KUBERNETES_SERVICE_HOST) {
  kc.loadFromCluster();
} else {
  kc.loadFromDefault();
}

const portForwardApi = new k8s.PortForward(kc);
const coreV1 = kc.makeApiClient(k8s.CoreV1Api);

// Returns the first running pod name for the given service selector in a namespace
async function resolvePod(
  namespace: string,
  instanceName: string,
): Promise<string> {
  const svc = await coreV1.readNamespacedService(instanceName, namespace);
  const selector = svc.body.spec?.selector;
  if (!selector) throw new Error(`Service ${instanceName} has no selector`);

  const labelSelector = Object.entries(selector)
    .map(([k, v]) => `${k}=${v}`)
    .join(",");

  const pods = await coreV1.listNamespacedPod(
    namespace,
    undefined,
    undefined,
    undefined,
    undefined,
    labelSelector,
  );
  const running = pods.body.items?.find((p) => p.status?.phase === "Running");
  if (!running?.metadata?.name) {
    throw new Error(`No running pod found for ${instanceName}`);
  }
  return running.metadata.name;
}

// WebSocket upgrade handler — attached to the Node.js HTTP server directly
export function attachPortForwardWS(server: ServerType) {
  const wss = new WebSocketServer({ noServer: true });

  server.on(
    "upgrade",
    async (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const url = new URL(req.url ?? "", `http://${req.headers.host}`);
      const match = url.pathname.match(/^\/portforward\/([^/]+)\/([^/]+)$/);
      if (!match) {
        socket.destroy();
        return;
      }

      const [, namespace, instanceName] = match;
      const port = parseInt(url.searchParams.get("port") ?? "0", 10);
      if (!port) {
        socket.destroy();
        return;
      }

      // Authenticate via x-api-key
      const apiKey = req.headers["x-api-key"] as string | undefined;
      if (!apiKey) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }

      try {
        const session = await auth.api.getSession({
          headers: new Headers({ "x-api-key": apiKey }),
        });
        if (!session?.user) {
          socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
          socket.destroy();
          return;
        }
      } catch {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }

      wss.handleUpgrade(
        req,
        socket,
        head,
        async (ws: WebSocket) => {
          try {
            const podName = await resolvePod(namespace!, instanceName!);

            const wsStream = createWebSocketStream(ws, {
              objectMode: false,
            }) as Duplex;

            // portForward(namespace, pod, ports, stdout, stderr, stdin)
            await portForwardApi.portForward(
              namespace!,
              podName,
              [port],
              wsStream,
              null,
              wsStream,
            );
          } catch (err: unknown) {
            const message =
              err instanceof Error ? err.message : "Port-forward failed";
            ws.close(1011, message);
          }
        },
      );
    },
  );
}
