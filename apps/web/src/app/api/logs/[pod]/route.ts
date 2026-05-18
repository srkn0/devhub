import type { NextRequest } from "next/server";

// Server-Sent Events proxy for pod-log streaming. We can't go through the
// generic middleware (NextResponse.rewrite) for SSE because that path
// buffers the body — events sit in the buffer until the connection
// closes, which makes the UI look frozen and only flush on pause.
//
// This handler instead opens a streaming fetch to SERVER_URL and pipes
// `upstream.body` straight back. Node's fetch returns a ReadableStream,
// and handing that to `new Response(stream)` preserves chunked transfer
// so each `event:`/`data:` block reaches the browser as it's emitted.
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ pod: string }> },
) {
  const serverUrl = process.env.SERVER_URL;
  if (!serverUrl) {
    return new Response("SERVER_URL is not configured", { status: 500 });
  }

  const { pod } = await params;
  const search = new URL(req.url).search;
  const upstream = await fetch(
    `${serverUrl}/api/logs/${encodeURIComponent(pod)}${search}`,
    {
      headers: req.headers,
      // EventSource emits GET; no body to forward.
      cache: "no-store",
    },
  );

  return new Response(upstream.body, {
    status: upstream.status,
    headers: upstream.headers,
  });
}
