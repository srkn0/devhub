import "dotenv/config";
import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

export const env = createEnv({
  server: {
    DATABASE_URL: z.string().min(1),
    BETTER_AUTH_SECRET: z.string().min(32),
    BETTER_AUTH_URL: z.url(),
    CORS_ORIGIN: z.url(),
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    // Optional shared-parent domain for auth cookies. When set, cookies are
    // scoped to ".<domain>" with SameSite=None so the web and server may run
    // on different subdomains. When unset, cookies stay first-party with
    // SameSite=Lax (recommended unless you actually need cross-subdomain).
    COOKIE_DOMAIN: z.string().min(1).optional(),
  },
  runtimeEnv: process.env,
  emptyStringAsUndefined: true,
});
