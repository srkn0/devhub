import { evlogMiddleware } from "evlog/next";
import { NextResponse, type NextRequest } from "next/server";

const evlog = evlogMiddleware();

// Same-origin proxy AND evlog request tagging. We do the rewrite here
// (not in next.config.ts's `rewrites`) because rewrite destinations
// there are evaluated at build time and would bake whatever SERVER_URL
// value was present then — the chart sets SERVER_URL at runtime via
// a Secret, so a baked value would always be wrong.
export async function proxy(req: NextRequest) {
  // Let evlog tag the request (adds x-request-id, x-evlog-start).
  const evlogResp = await evlog(req);

  const serverUrl = process.env.SERVER_URL;
  if (!serverUrl) return evlogResp;

  const url = new URL(req.url);
  const target = new URL(url.pathname + url.search, serverUrl);
  return NextResponse.rewrite(target);
}

export const config = {
  matcher: ["/api/:path*", "/trpc/:path*"],
};
