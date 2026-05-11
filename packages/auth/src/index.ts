import { createPrismaClient } from "@devhub/db";
import { env } from "@devhub/env/server";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { admin, organization } from "better-auth/plugins";
import { apiKey } from "@better-auth/api-key";

export function createAuth() {
  const prisma = createPrismaClient();

  return betterAuth({
    database: prismaAdapter(prisma, {
      provider: "postgresql",
    }),
    trustedOrigins: [env.CORS_ORIGIN, env.BETTER_AUTH_URL],
    emailAndPassword: {
      enabled: true,
    },
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    advanced: {
      crossSubDomainCookies: {
        enabled: true,
        domain: "aporoute.de",  // shared parent domain
      },
      defaultCookieAttributes: {
        sameSite: "none",
        secure: true,
        httpOnly: true,
      },
    },
    // enableSessionForAPIKeys: @better-auth/api-key@1.6.10 has no verifyApiKey() — keys are
    // hashed so direct DB lookup isn't viable. Drop this once the package ships a server-side
    // verify function and replace with an explicit verifyApiKey call in context.ts.
    plugins: [admin(), organization(), apiKey({ enableSessionForAPIKeys: true })],
  });
}

export const auth = createAuth();
