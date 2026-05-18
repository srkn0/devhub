// packages/auth/src/mailer.ts
//
// Transactional email plumbing. Used by BetterAuth's password-reset callback
// (and later by admin-triggered notifications). Singleton transport so we
// don't open a new SMTP connection per send.
//
// Dev-mode contract: when SMTP_HOST is unset, `sendMail` logs the message to
// stdout instead of opening a connection. That keeps `helm install` working
// out of the box without forcing every demo'er to spin up a Mailpit. The
// log line is structured enough that you can pipe it through any log tool
// to grab e.g. password-reset tokens during local testing.

import { env } from "@devhub/env/server";
import nodemailer, { type Transporter } from "nodemailer";

let cached: Transporter | null = null;
let cacheKey = "";

function buildTransport(): Transporter | null {
  if (!env.SMTP_HOST) return null;
  return nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    auth:
      env.SMTP_USER && env.SMTP_PASS
        ? { user: env.SMTP_USER, pass: env.SMTP_PASS }
        : undefined,
  });
}

function getTransport(): Transporter | null {
  // Re-cache when env changes — useful during dev hot-reload, no-op in prod.
  const key = [env.SMTP_HOST ?? "", env.SMTP_PORT, env.SMTP_USER ?? "", env.SMTP_SECURE].join("|");
  if (key !== cacheKey) {
    cached = buildTransport();
    cacheKey = key;
  }
  return cached;
}

export interface MailMessage {
  to: string;
  subject: string;
  /** Plaintext body — required. Some receivers strip HTML; always provide text. */
  text: string;
  /** Optional HTML body — added as the second alternative when present. */
  html?: string;
}

export async function sendMail(msg: MailMessage): Promise<void> {
  const transport = getTransport();
  const from = env.SMTP_FROM ?? "devhub <noreply@localhost>";

  if (!transport) {
    // In production, refuse to log secrets-bearing bodies (password reset
    // URLs etc.) to stdout. A misconfigured SMTP_HOST in prod should fail
    // loud rather than silently leak the reset token to whatever scrapes
    // container logs.
    if (env.NODE_ENV === "production") {
      throw new Error(
        "[mailer] cannot deliver mail in production — SMTP_HOST is not configured. " +
          "Set SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS or this message will be dropped.",
      );
    }
    // Dev fallback: pretty-print so a developer scanning logs can find it.
    console.log("");
    console.log("[mailer] (no SMTP configured — logging instead)");
    console.log(`  from:    ${from}`);
    console.log(`  to:      ${msg.to}`);
    console.log(`  subject: ${msg.subject}`);
    console.log("  ---");
    for (const line of msg.text.split("\n")) {
      console.log(`  ${line}`);
    }
    console.log("");
    return;
  }

  await transport.sendMail({
    from,
    to: msg.to,
    subject: msg.subject,
    text: msg.text,
    html: msg.html,
  });
}
