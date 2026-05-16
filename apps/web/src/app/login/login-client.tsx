"use client";

import { DevhubMark } from "@devhub/ui/components/dh-atoms";
import { DhCard } from "@devhub/ui/components/dh-card";
import { DhTabs } from "@devhub/ui/components/dh-tabs";
import { useState } from "react";

import SignInForm from "@/components/sign-in-form";
import SignUpForm from "@/components/sign-up-form";

type Mode = "signin" | "signup";

export default function LoginClient({ initialMode }: { initialMode: Mode }) {
  const [mode, setMode] = useState<Mode>(initialMode);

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
        {/* logo */}
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <DevhubMark size={40} />
          <span style={{ fontSize: 22, fontWeight: 600, letterSpacing: "-0.02em", color: "var(--fg)" }}>devhub</span>
        </div>

        <DhCard padding={0} style={{ width: "100%", overflow: "hidden" }} elevated>
          <div style={{ padding: "20px 22px 6px", textAlign: "center" }}>
            <h1 style={{ margin: 0, fontSize: 18, fontWeight: 600, letterSpacing: "-0.01em", color: "var(--fg)" }}>
              {mode === "signin" ? "Welcome back" : "Create your account"}
            </h1>
            <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--fg-muted)" }}>
              {mode === "signin"
                ? "Sign in to access your environments and workspaces."
                : "Sign up for a developer self-service environment."}
            </p>
          </div>

          <div style={{ padding: "10px 22px 0" }}>
            <DhTabs
              value={mode}
              onChange={(v) => setMode(v as Mode)}
              tabs={[
                { value: "signin", label: "Sign in" },
                { value: "signup", label: "Sign up" },
              ]}
            />
          </div>

          <div style={{ padding: "20px 22px 22px" }}>
            {mode === "signin" ? (
              <SignInForm onSwitchToSignUp={() => setMode("signup")} />
            ) : (
              <SignUpForm onSwitchToSignIn={() => setMode("signin")} />
            )}
          </div>
        </DhCard>
      </div>
    </div>
  );
}
