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
    trustedOrigins: [env.BETTER_AUTH_URL],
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
      // Email changes require verification of the new address. Without
      // this, an attacker with a stolen session can swap the email then
      // request a password reset — turning session theft into permanent
      // account takeover. The verification link is signed by BetterAuth
      // and expires per its default policy.
      changeEmail: {
        enabled: true,
        sendChangeEmailVerification: async ({
          user,
          newEmail,
          url,
        }: {
          user: { name?: string | null; email: string };
          newEmail: string;
          url: string;
        }) => {
          await sendMail({
            to: newEmail,
            subject: "Confirm your new devhub email",
            text: [
              `Hi ${user.name ?? "there"},`,
              "",
              `Someone (likely you) asked to change the devhub address on ${user.email} to this one.`,
              "Confirm the change with this link:",
              url,
              "",
              "If you weren't expecting this, ignore the email — the change won't apply.",
            ].join("\n"),
          });
        },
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
            // First registered user gets platform-admin. Wrap the count +
            // decision in a transaction with a Postgres advisory lock so two
            // concurrent first-signups can't both observe "0 admins" and
            // both self-promote. Lock key is an arbitrary fixed integer —
            // every concurrent first-user attempt serialises on it.
            const role = await prisma.$transaction(async (tx) => {
              // $executeRaw, not $queryRaw: pg_advisory_xact_lock returns SQL
              // `void`, which Prisma's pg driver adapter cannot deserialize
              // as a result column. $executeRaw only reports the row count.
              await tx.$executeRaw`SELECT pg_advisory_xact_lock(4815162342)`;
              const existing = await tx.user.count({ where: { role: "admin" } });
              return existing === 0 ? "admin" : null;
            });
            if (role) return { data: { ...user, role } };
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
            // Derive `secure` from the public URL's protocol rather than
            // NODE_ENV — a staging deployment running NODE_ENV=production
            // behind HTTP (e.g. internal cluster URL during a migration)
            // would otherwise issue cookies the browser drops silently.
            secure: env.BETTER_AUTH_URL.startsWith("https://"),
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
