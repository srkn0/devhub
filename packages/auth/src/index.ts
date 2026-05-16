import { createPrismaClient } from "@devhub/db";
import { env } from "@devhub/env/server";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { admin, organization } from "better-auth/plugins";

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
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            const member = await prisma.member.findFirst({
              where: { userId: session.userId },
              select: { organizationId: true },
              orderBy: { createdAt: "asc" },
            });
            return {
              data: {
                ...session,
                activeOrganizationId: member?.organizationId ?? null,
              },
            };
          },
        },
      },
    },
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    advanced: env.COOKIE_DOMAIN
      ? {
          crossSubDomainCookies: {
            enabled: true,
            domain: env.COOKIE_DOMAIN,
          },
          defaultCookieAttributes: {
            sameSite: "none",
            secure: true,
            httpOnly: true,
          },
        }
      : {
          defaultCookieAttributes: {
            sameSite: "lax",
            secure: env.NODE_ENV === "production",
            httpOnly: true,
          },
        },
    plugins: [
      admin(),
      organization(),
    ],
  });
}

export const auth = createAuth();
