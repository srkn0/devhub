"use client";

// Per-segment React error boundary. Next.js catches any error thrown
// during render of a child segment and routes it here instead of unmounting
// the layout. The Shell stays around so the user can navigate elsewhere.
import { DhButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { useEffect } from "react";

export default function ErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Surface the error so it's visible in browser devtools (Next strips it
    // from the prop in production and only exposes `digest` so server-side
    // logs are the source of truth — we still log the message in dev).
    if (process.env.NODE_ENV !== "production") {
      console.error("[app] render error", error);
    }
  }, [error]);

  return (
    <DhCard padding={32} style={{ maxWidth: 560, margin: "48px auto" }}>
      <h2 style={{ marginTop: 0, fontSize: 18 }}>Something went wrong</h2>
      <p style={{ color: "var(--fg-muted)", marginTop: 6, marginBottom: 18 }}>
        This page hit an unhandled error. Try again, or head back to the dashboard.
        {error.digest && (
          <>
            {" "}Reference: <code style={{ fontFamily: "var(--font-mono)" }}>{error.digest}</code>
          </>
        )}
      </p>
      <div style={{ display: "flex", gap: 8 }}>
        <DhButton variant="primary" onClick={reset}>Try again</DhButton>
      </div>
    </DhCard>
  );
}
