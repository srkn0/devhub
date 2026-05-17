"use client";

import { DhButton } from "@devhub/ui/components/dh-button";
import { DhInput } from "@devhub/ui/components/dh-input";
import { Icon } from "@devhub/ui/components/icon";
import { useForm } from "@tanstack/react-form";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import z from "zod";

import { authClient } from "@/lib/auth-client";

export default function SignInForm({ onSwitchToSignUp }: { onSwitchToSignUp: () => void }) {
  const router = useRouter();

  const form = useForm({
    defaultValues: { email: "", password: "" },
    onSubmit: async ({ value }) => {
      await authClient.signIn.email(
        { email: value.email, password: value.password },
        {
          onSuccess: () => {
            toast.success("Signed in");
            router.push("/");
          },
          onError: (error) => {
            toast.error(error.error.message || error.error.statusText);
          },
        },
      );
    },
    validators: {
      onSubmit: z.object({
        email: z.email("Enter a valid email."),
        password: z.string().min(8, "Password must be at least 8 characters."),
      }),
    },
  });

  return (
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

      <form.Field name="password">
        {(field) => (
          <Field label="Password" error={field.state.meta.errors[0]?.message}>
            <DhInput
              id={field.name}
              name={field.name}
              type="password"
              value={field.state.value}
              onChange={field.handleChange}
              onBlur={field.handleBlur}
              prefix={<Icon name="key" size={13} />}
              autoComplete="current-password"
            />
          </Field>
        )}
      </form.Field>

      <div style={{ display: "flex", justifyContent: "flex-end", marginTop: -6 }}>
        <Link
          href="/forgot-password"
          style={{ fontSize: 12, color: "var(--fg-muted)", textDecoration: "none" }}
        >
          Forgot password?
        </Link>
      </div>

      <form.Subscribe selector={(s) => ({ canSubmit: s.canSubmit, isSubmitting: s.isSubmitting })}>
        {({ canSubmit, isSubmitting }) => (
          <DhButton type="submit" variant="primary" size="lg" fullWidth disabled={!canSubmit || isSubmitting}>
            {isSubmitting ? "Signing in…" : "Sign in"}
          </DhButton>
        )}
      </form.Subscribe>

      <p style={{ margin: "4px 0 0", fontSize: 12.5, color: "var(--fg-muted)", textAlign: "center" }}>
        New here?{" "}
        <button
          type="button"
          onClick={onSwitchToSignUp}
          style={{
            background: "transparent",
            border: 0,
            padding: 0,
            color: "var(--accent)",
            fontSize: "inherit",
            fontWeight: 500,
            cursor: "pointer",
          }}
        >
          Create an account
        </button>
      </p>
    </form>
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
