import { DhButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import Link from "next/link";

export default function NotFound() {
  return (
    <DhCard padding={32} style={{ maxWidth: 560, margin: "48px auto", textAlign: "center" }}>
      <div style={{ fontSize: 32, fontWeight: 600, color: "var(--fg-muted)" }}>404</div>
      <h2 style={{ marginTop: 6, fontSize: 18 }}>Page not found</h2>
      <p style={{ color: "var(--fg-muted)", marginTop: 6, marginBottom: 18 }}>
        The URL doesn't match any route. The resource may have been deleted or you may have
        mistyped the address.
      </p>
      <Link href="/" style={{ textDecoration: "none" }}>
        <DhButton variant="primary">Back to dashboard</DhButton>
      </Link>
    </DhCard>
  );
}
