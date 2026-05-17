"use client";

import { DevhubMark } from "@devhub/ui/components/dh-atoms";
import { DhButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { DhInput } from "@devhub/ui/components/dh-input";
import { Icon } from "@devhub/ui/components/icon";
import { useForm } from "@tanstack/react-form";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import z from "zod";

import { authClient } from "@/lib/auth-client";

export default function ResetPasswordClient() {
  const router = useRouter();
  const search = useSearchParams();
  // BetterAuth includes the token as ?token=... on the reset URL. Capture
  // it once on mount so a refresh during typing doesn't kick the user back
  // to a missing-token state.
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => {
    setToken(search.get("token"));
  }, [search]);

  const form = useForm({
    defaultValues: { password: "", confirm: "" },
    onSubmit: async ({ value }) => {
      if (!token) return;
      await authClient.resetPassword(
        { newPassword: value.password, token },
        {
          onSuccess: () => {
            toast.success("Password updated. Sign in with the new one.");
            router.push("/login");
          },
          onError: (err) => {
            toast.error(err.error.message || err.error.statusText);
          },
        },
      );
    },
    validators: {
      onSubmit: z
        .object({
          password: z.string().min(8, "Password must be at least 8 characters."),
          confirm: z.string(),
        })
        .refine((d) => d.password === d.confirm, {
          message: "Passwords don't match.",
          path: ["confirm"],
        }),
    },
  });

  if (token === null) {
    // Render-time gate: searchParams haven't resolved yet OR there's no token.
    // Both paths fall here briefly; if it stays null we render the error.
    return (
      <Wrap>
        <p style={{ margin: 0, fontSize: 13, color: "var(--fg-muted)" }}>
          Verifying reset link…
        </p>
      </Wrap>
    );
  }

  if (!token) {
    return (
      <Wrap title="Link is missing or invalid">
        <p style={{ margin: 0, fontSize: 13, color: "var(--fg-muted)" }}>
          Request a fresh reset link from the sign-in page.
        </p>
        <Link href="/forgot-password" style={{ textDecoration: "none", display: "block", marginTop: 16 }}>
          <DhButton variant="primary" size="lg" fullWidth>
            Request new link
          </DhButton>
        </Link>
      </Wrap>
    );
  }

  return (
    <Wrap title="Set a new password" subtitle="Choose something you haven't used here before.">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          e.stopPropagation();
          form.handleSubmit();
        }}
        style={{ display: "flex", flexDirection: "column", gap: 14 }}
      >
        <form.Field name="password">
          {(field) => (
            <Field label="New password" error={field.state.meta.errors[0]?.message}>
              <DhInput
                id={field.name}
                name={field.name}
                type="password"
                value={field.state.value}
                onChange={field.handleChange}
                onBlur={field.handleBlur}
                prefix={<Icon name="key" size={13} />}
                autoFocus
                autoComplete="new-password"
              />
            </Field>
          )}
        </form.Field>

        <form.Field name="confirm">
          {(field) => (
            <Field label="Confirm password" error={field.state.meta.errors[0]?.message}>
              <DhInput
                id={field.name}
                name={field.name}
                type="password"
                value={field.state.value}
                onChange={field.handleChange}
                onBlur={field.handleBlur}
                prefix={<Icon name="key" size={13} />}
                autoComplete="new-password"
              />
            </Field>
          )}
        </form.Field>

        <form.Subscribe selector={(s) => ({ canSubmit: s.canSubmit, isSubmitting: s.isSubmitting })}>
          {({ canSubmit, isSubmitting }) => (
            <DhButton type="submit" variant="primary" size="lg" fullWidth disabled={!canSubmit || isSubmitting}>
              {isSubmitting ? "Updating…" : "Update password"}
            </DhButton>
          )}
        </form.Subscribe>
      </form>
    </Wrap>
  );
}

function Wrap({
  title,
  subtitle,
  children,
}: {
  title?: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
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
          {(title || subtitle) && (
            <div style={{ padding: "20px 22px 6px", textAlign: "center" }}>
              {title && (
                <h1 style={{ margin: 0, fontSize: 18, fontWeight: 600, letterSpacing: "-0.01em", color: "var(--fg)" }}>
                  {title}
                </h1>
              )}
              {subtitle && (
                <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--fg-muted)" }}>{subtitle}</p>
              )}
            </div>
          )}
          <div style={{ padding: "20px 22px 22px" }}>{children}</div>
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
