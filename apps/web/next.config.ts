import "@devhub/env/web";
import type { NextConfig } from "next";

// The browser only ever talks to the web origin; Next.js proxies `/api/*`
// and `/trpc/*` to the in-cluster server Service. SERVER_URL is a runtime
// env (Helm value), not baked in — so the same image works in every cluster.
const serverUrl = process.env.SERVER_URL ?? "http://localhost:3000";

const nextConfig: NextConfig = {
  typedRoutes: true,
  reactCompiler: true,
  output: "standalone",
  async rewrites() {
    return [
      { source: "/api/:path*", destination: `${serverUrl}/api/:path*` },
      { source: "/trpc/:path*", destination: `${serverUrl}/trpc/:path*` },
    ];
  },
  ...(process.env.ALLOWED_DEV_ORIGIN && {
    allowedDevOrigins: [process.env.ALLOWED_DEV_ORIGIN],
  }),
};

export default nextConfig;
