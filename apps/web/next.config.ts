import "@devhub/env/web";
import type { NextConfig } from "next";

// The browser hits the web origin for /api/* and /trpc/*; the proxy is
// done by src/middleware.ts at request time (not by next.config.ts's
// `rewrites`, whose destinations are frozen at build time and would
// bake in whatever SERVER_URL value happened to be set during `next
// build`).
const nextConfig: NextConfig = {
  typedRoutes: true,
  reactCompiler: true,
  output: "standalone",
  ...(process.env.ALLOWED_DEV_ORIGIN && {
    allowedDevOrigins: [process.env.ALLOWED_DEV_ORIGIN],
  }),
};

export default nextConfig;
