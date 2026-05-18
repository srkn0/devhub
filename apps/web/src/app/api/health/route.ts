// Plain process-up probe. Exists outside the auth-gated middleware path
// so a kubelet probe doesn't pay the auth/proxy cost on every check.
// Server-availability checks belong on the server's /readyz, not here —
// web readiness only signals "Next.js is serving requests on this pod".
export const runtime = "nodejs";
export const dynamic = "force-static";

export function GET(): Response {
  return new Response("ok", {
    status: 200,
    headers: { "content-type": "text/plain", "cache-control": "no-store" },
  });
}
