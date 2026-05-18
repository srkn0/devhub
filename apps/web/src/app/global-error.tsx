"use client";

// global-error replaces the root layout when an error escapes every other
// error boundary (including the root error.tsx). Must render its own <html>
// + <body> because the layout is gone at this point. Keep it minimal and
// dependency-free so a broken provider can't crash this boundary too.
import { useEffect } from "react";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") {
      console.error("[app] global error", error);
    }
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          fontFamily: "system-ui, sans-serif",
          margin: 0,
          padding: 48,
          background: "#f7f7f8",
          color: "#111",
        }}
      >
        <main style={{ maxWidth: 560, margin: "0 auto" }}>
          <h1 style={{ fontSize: 20, marginBottom: 8 }}>The app crashed</h1>
          <p style={{ color: "#555" }}>
            Something went wrong outside of every page-level boundary.
            {error.digest && (
              <>
                {" "}Reference: <code>{error.digest}</code>
              </>
            )}
          </p>
          <button
            type="button"
            onClick={reset}
            style={{
              marginTop: 16,
              padding: "8px 14px",
              borderRadius: 6,
              border: "1px solid #ccc",
              background: "#fff",
              cursor: "pointer",
            }}
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
