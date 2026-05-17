"use client";

import { CopyButton } from "@devhub/ui/components/copy-button";
import { SectionHeader } from "@devhub/ui/components/dh-atoms";
import { DhButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { DhInput } from "@devhub/ui/components/dh-input";
import { Icon } from "@devhub/ui/components/icon";
import { PageHeader } from "@devhub/ui/components/page-header";
import { useTheme } from "next-themes";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";

const THEMES = [
  { id: "light", label: "Light", icon: "sun" },
  { id: "dark", label: "Dark", icon: "moon" },
  { id: "system", label: "System", icon: "settings" },
] as const;

export default function SettingsClient({ name, email }: { name: string; email: string }) {
  const router = useRouter();
  const { theme, setTheme, resolvedTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // Optimistic local state — the server is the source of truth on refresh,
  // but the form snapping back to the old value while the request is in
  // flight is annoying. authClient.changeEmail updates the session cookie's
  // user, so the next router.refresh() picks up the change.
  const [emailDraft, setEmailDraft] = useState(email);
  const [emailSaving, setEmailSaving] = useState(false);
  const emailDirty = emailDraft.trim().length > 0 && emailDraft !== email;

  async function saveEmail() {
    if (!emailDirty || emailSaving) return;
    setEmailSaving(true);
    try {
      await authClient.changeEmail(
        { newEmail: emailDraft.trim() },
        {
          onSuccess: () => {
            toast.success("Email updated");
            router.refresh();
          },
          onError: (err) => {
            toast.error(err.error.message || "Email update failed");
            setEmailDraft(email);
          },
        },
      );
    } finally {
      setEmailSaving(false);
    }
  }

  async function signOut() {
    try {
      await authClient.signOut();
      toast.success("Signed out");
      router.push("/login");
    } catch {
      toast.error("Sign out failed");
    }
  }

  return (
    <div style={{ maxWidth: 720, margin: "0 auto", display: "flex", flexDirection: "column", gap: 24 }}>
      <PageHeader title="Settings" subtitle="Your profile, appearance, and account actions." />

      <DhCard padding={18}>
        <SectionHeader title="Profile" eyebrow="Account" dense />
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <ReadRow label="Name">{name || "—"}</ReadRow>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <label
              htmlFor="settings-email"
              style={{
                fontSize: 11,
                color: "var(--fg-subtle)",
                fontWeight: 600,
                textTransform: "uppercase",
                letterSpacing: "0.06em",
              }}
            >
              Email
            </label>
            <div style={{ display: "flex", gap: 8 }}>
              <DhInput
                id="settings-email"
                type="email"
                value={emailDraft}
                onChange={setEmailDraft}
                containerStyle={{ flex: 1 }}
              />
              <CopyButton text={emailDraft} />
              <DhButton
                variant="primary"
                disabled={!emailDirty || emailSaving}
                onClick={saveEmail}
              >
                {emailSaving ? "Saving…" : "Save"}
              </DhButton>
            </div>
            <p style={{ margin: "4px 0 0", fontSize: 11.5, color: "var(--fg-subtle)" }}>
              Changes are applied immediately — no verification email.
            </p>
          </div>
        </div>
      </DhCard>

      <DhCard padding={18}>
        <SectionHeader title="Appearance" eyebrow="Theme" dense />
        <div style={{ display: "flex", gap: 8 }}>
          {mounted &&
            THEMES.map((t) => {
              const active = theme === t.id;
              return (
                <DhButton
                  key={t.id}
                  variant={active ? "soft" : "default"}
                  icon={t.icon}
                  onClick={() => setTheme(t.id)}
                >
                  {t.label}
                </DhButton>
              );
            })}
        </div>
        {mounted && (
          <p style={{ marginTop: 10, fontSize: 11.5, color: "var(--fg-subtle)" }}>
            Currently rendering in <strong>{resolvedTheme}</strong> mode.
          </p>
        )}
      </DhCard>

      <DhCard padding={18} style={{ borderColor: "color-mix(in oklch, var(--status-failed) 25%, var(--border))" }}>
        <SectionHeader title="Danger zone" dense />
        <DhButton variant="danger" icon="arrowRight" onClick={signOut}>
          Sign out
        </DhButton>
      </DhCard>
    </div>
  );
}

function ReadRow({ label, children, mono }: { label: string; children: React.ReactNode; mono?: boolean }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 12,
        padding: "8px 10px",
        background: "var(--bg-sunken)",
        border: "1px solid var(--border)",
        borderRadius: 6,
      }}
    >
      <span style={{ fontSize: 11, color: "var(--fg-subtle)", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.06em", minWidth: 60 }}>
        {label}
      </span>
      <span style={{ flex: 1, fontSize: 13, color: "var(--fg)", fontFamily: mono ? "var(--font-mono)" : undefined, display: "flex", alignItems: "center", gap: 8 }}>
        {children}
      </span>
    </div>
  );
}

// suppress unused import warning if Icon ends up unused after edits
void Icon;
