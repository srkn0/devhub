import "@devhub/env/web";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  typedRoutes: true,
  reactCompiler: true,
  output: "standalone",
  ...(process.env.ALLOWED_DEV_ORIGIN && {
    allowedDevOrigins: [process.env.ALLOWED_DEV_ORIGIN],
  }),
};

export default nextConfig;
