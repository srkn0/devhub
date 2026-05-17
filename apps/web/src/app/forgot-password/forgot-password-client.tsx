"use client";

import { DevhubMark } from "@devhub/ui/components/dh-atoms";
import { DhButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { DhInput } from "@devhub/ui/components/dh-input";
import { Icon } from "@devhub/ui/components/icon";
import { useForm } from "@tanstack/react-form";
import Link from "next/link";
import { useState } from "react";
import z from "zod";

import { authClient } from "@/lib/auth-client";

export default function ForgotPasswordClient() {
  // Show the same "check your inbox" copy whether or not the email is in
  // the system. Disclosing existence is a low-grade enumeration vector.
  const [submitted, setSubmitted] = useState(false);

  const form = useForm({
    defaultValues: { email: "" },
    onSubmit: async ({ value }) => {
      const redirectTo = `${window.location.origin}/reset-password`;
      await authClient.requestPasswordReset(
        { email: value.email, redirectTo },
        {
          onSuccess: () => setSubmitted(true),
          // Treat errors the same as success in the UI; mailer logs anything
          // worth diagnosing server-side.
          onError: () => setSubmitted(true),
        },
      );
    },
    validators: {
      onSubmit: z.object({ email: z.email("Enter a valid email.") }),
    },
  });

  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "32px 16px",
        background: "var(--bg)",
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 20, width: "100%", maxWidth: 420 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <DevhubMark size={40} />
          <span style={{ fontSize: 22, fontWeight: 600, letterSpacing: "-0.02em", color: "var(--fg)" }}>devhub</span>
        </div>

        <DhCard padding={0} style={{ width: "100%", overflow: "hidden" }} elevated>
          <div style={{ padding: "20px 22px 6px", textAlign: "center" }}>
            <h1 style={{ margin: 0, fontSize: 18, fontWeight: 600, letterSpacing: "-0.01em", color: "var(--fg)" }}>
              Reset your password
            </h1>
            <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--fg-muted)" }}>
              {submitted
                ? "If that email is registered, a reset link is on its way."
                : "Enter the email associated with your devhub account."}
            </p>
          </div>

          <div style={{ padding: "20px 22px 22px" }}>
            {submitted ? (
              <Link href="/login" style={{ textDecoration: "none" }}>
                <DhButton variant="primary" size="lg" fullWidth>
                  Back to sign in
                </DhButton>
              </Link>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  form.handleSubmit();
                }}
                style={{ display: "flex", flexDirection: "column", gap: 14 }}
              >
                <form.Field name="email">
                  {(field) => (
                    <Field label="Email" error={field.state.meta.errors[0]?.message}>
                      <DhInput
                        id={field.name}
                        name={field.name}
                        type="email"
                        value={field.state.value}
                        onChange={field.handleChange}
                        onBlur={field.handleBlur}
                        prefix={<Icon name="user" size={13} />}
                        autoFocus
                        autoComplete="email"
                      />
                    </Field>
                  )}
                </form.Field>

                <form.Subscribe selector={(s) => ({ canSubmit: s.canSubmit, isSubmitting: s.isSubmitting })}>
                  {({ canSubmit, isSubmitting }) => (
                    <DhButton type="submit" variant="primary" size="lg" fullWidth disabled={!canSubmit || isSubmitting}>
                      {isSubmitting ? "Sending…" : "Send reset link"}
                    </DhButton>
                  )}
                </form.Subscribe>

                <p style={{ margin: "4px 0 0", fontSize: 12.5, color: "var(--fg-muted)", textAlign: "center" }}>
                  Remembered it?{" "}
                  <Link href="/login" style={{ color: "var(--accent)", fontWeight: 500, textDecoration: "none" }}>
                    Back to sign in
                  </Link>
                </p>
              </form>
            )}
          </div>
        </DhCard>
      </div>
    </div>
  );
}

function Field({ label, error, children }: { label: string; error?: string; children: React.ReactNode }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <label style={{ fontSize: 12.5, fontWeight: 600, color: "var(--fg)" }}>{label}</label>
      {children}
      {error && <span style={{ fontSize: 11.5, color: "var(--status-failed)" }}>{error}</span>}
    </div>
  );
}
