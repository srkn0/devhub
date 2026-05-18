// Top-level loading fallback. Renders during the Suspense boundary that
// Next.js puts around every segment, so a slow server component (e.g. the
// auth-gated layout fetching the session) doesn't leave the previous page
// frozen mid-render.
import { DhCard } from "@devhub/ui/components/dh-card";
import { DhSkeleton } from "@devhub/ui/components/dh-atoms";

export default function Loading() {
  return (
    <DhCard padding={24} style={{ maxWidth: 720, margin: "32px auto" }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <DhSkeleton w="40%" h={20} />
        <DhSkeleton w="100%" h={14} />
        <DhSkeleton w="85%" h={14} />
        <DhSkeleton w="92%" h={14} />
      </div>
    </DhCard>
  );
}
