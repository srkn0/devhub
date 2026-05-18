import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

// SERVER_URL is server-side only (read by next.config.ts rewrites and any
// server components that talk to the API). Client code uses relative paths
// (`/api/...`, `/trpc/...`) which Next.js proxies to SERVER_URL at runtime.
export const env = createEnv({
  server: {
    SERVER_URL: z.url().optional(),
  },
  runtimeEnv: {
    SERVER_URL: process.env.SERVER_URL,
  },
  emptyStringAsUndefined: true,
});
