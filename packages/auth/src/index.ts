import { createPrismaClient } from "@devhub/db";
import { env } from "@devhub/env/server";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { admin, organization } from "better-auth/plugins";

import { sendMail } from "./mailer";

/**
 * Derive a shared cookie domain from BETTER_AUTH_URL when the operator hasn't
 * set COOKIE_DOMAIN explicitly. For api.devhub.example.com we infer
 * `devhub.example.com` so cookies set by the server are also visible to the
 * web app on a sibling subdomain. Falls back to host-only cookies for
 * localhost, raw IPs, and apex-only deployments (foo.com).
 *
 * This intentionally doesn't consult the public suffix list — it's a "best
 * effort" default. Set COOKIE_DOMAIN explicitly for production rollouts on
 * registry-style domains (e.g. *.co.uk).
 */
function deriveCookieDomain(url: string): string | undefined {
  try {
    const host = new URL(url).hostname;
    if (host === "localhost" || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return undefined;
    const parts = host.split(".");
    if (parts.length < 3) return undefined; // apex domain like foo.com
    return parts.slice(1).join(".");
  } catch {
    return undefined;
  }
}

export function createAuth() {
  const prisma = createPrismaClient();
  const cookieDomain = env.COOKIE_DOMAIN ?? deriveCookieDomain(env.BETTER_AUTH_URL);

  return betterAuth({
    database: prismaAdapter(prisma, {
      provider: "postgresql",
    }),
    trustedOrigins: [env.CORS_ORIGIN, env.BETTER_AUTH_URL],
    emailAndPassword: {
      enabled: true,
      // BetterAuth invokes this when authClient.requestPasswordReset() is
      // called. The url already includes the reset token; we just deliver it.
      sendResetPassword: async ({ user, url }) => {
        await sendMail({
          to: user.email,
          subject: "Reset your devhub password",
          text: [
            `Hi ${user.name ?? "there"},`,
            "",
            "Use this link to reset your devhub password:",
            url,
            "",
            "The link is valid for one hour. If you didn't request this, ignore the email.",
          ].join("\n"),
        });
      },
    },
    user: {
      // Internal-tool tradeoff: email changes don't require verification of
      // the new address. BetterAuth's guard predicates this on the user's
      // current emailVerified flag being false, and nothing in this app
      // flips that flag to true — so changeEmail always lands directly.
      changeEmail: {
        enabled: true,
        updateEmailWithoutVerification: true,
      },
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
      user: {
        create: {
          before: async (user) => {
            // First registered user gets platform-admin. Counted BEFORE the
            // insert because we're in the before-hook; once the row is in,
            // the count is 1 — but we're computing the post-insert ordinal,
            // not the current state, so we check for "no existing users".
            const existing = await prisma.user.count();
            if (existing === 0) {
              return { data: { ...user, role: "admin" } };
            }
            return { data: user };
          },
        },
      },
    },
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    advanced: cookieDomain
      ? {
          crossSubDomainCookies: {
            enabled: true,
            domain: cookieDomain,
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
