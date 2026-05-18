// packages/auth/src/mailer.ts
//
// Transactional email plumbing. Used by BetterAuth's password-reset callback
// (and later by admin-triggered notifications). Singleton transport so we
// don't open a new SMTP connection per send.
//
// Dev/demo contract: when SMTP_HOST is unset, `sendMail` logs the message
// (including any reset-URL with token) to stdout instead of opening a
// connection. This is intentional and works in every NODE_ENV — devhub is
// shipped as a portfolio + demo platform, and reviewers should be able to
// exercise password-reset / email-change without standing up a Mailpit
// or paying for an SMTP relay. The Helm chart NOTES surface this for
// operators who do want real delivery: set SMTP_HOST + SMTP_FROM and the
// fallback path is bypassed.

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
    // Demo fallback (see header comment): pretty-print so a reviewer poking
    // at the deployed instance can grab password-reset URLs from container
    // logs without setting up SMTP. Operators running real workloads should
    // configure SMTP_HOST — the chart NOTES point at this.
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
