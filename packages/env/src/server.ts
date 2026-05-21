import "dotenv/config";
import { createEnv } from "@t3-oss/env-core";
import { z } from "zod";

// Server-side env validation. Most fields are independent; SMTP_* has a
// cross-field constraint that's enforced after individual fields parse:
// if SMTP_HOST is set, SMTP_FROM must also be set (otherwise the mailer
// would silently fall back to noreply@localhost and emails would either
// bounce or land in spam).
const serverSchema = z
  .object({
    DATABASE_URL: z.string().min(1),
    BETTER_AUTH_SECRET: z.string().min(32),
    BETTER_AUTH_URL: z.url(),
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    // Optional shared-parent domain for auth cookies. When set, cookies are
    // scoped to ".<domain>" with SameSite=None so the web and server may run
    // on different subdomains. When unset, cookies stay first-party with
    // SameSite=Lax (recommended unless you actually need cross-subdomain).
    COOKIE_DOMAIN: z.string().min(1).optional(),

    // SMTP for transactional email (password resets, admin notifications).
    // All fields optional — when SMTP_HOST is unset, the mailer logs the
    // rendered message to stdout instead of sending (dev-mode path).
    SMTP_HOST: z.string().min(1).optional(),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),
    SMTP_FROM: z.string().email().optional(),
    // Set true for implicit TLS (port 465); false (the default) uses STARTTLS.
    SMTP_SECURE: z
      .union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")])
      .default(false),

    // Per-request timeout applied to every K8s API call (milliseconds).
    // Without this a wedged kube-apiserver can pin handlers forever.
    K8S_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(15000),
  })
  .refine((env) => !env.SMTP_HOST || !!env.SMTP_FROM, {
    message: "SMTP_FROM is required when SMTP_HOST is set",
    path: ["SMTP_FROM"],
  });

export const env = createEnv({
  server: serverSchema.shape,
  runtimeEnv: process.env,
  emptyStringAsUndefined: true,
});
