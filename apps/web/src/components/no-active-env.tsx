"use client";

import { EmptyState } from "@devhub/ui/components/dh-atoms";
import { DhButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import Link from "next/link";

interface NoActiveEnvProps {
  icon?: string;
  title?: string;
  body?: string;
}

export function NoActiveEnv({
  icon = "layers",
  title = "No active environment",
  body = "Switch to one using the selector in the sidebar, or create your own to get started.",
}: NoActiveEnvProps) {
  return (
    <DhCard padding={36}>
      <EmptyState
        icon={icon}
        title={title}
        body={body}
        action={
          <Link href="/onboarding" style={{ textDecoration: "none" }}>
            <DhButton variant="primary" icon="plus">
              Get started
            </DhButton>
          </Link>
        }
      />
    </DhCard>
  );
}
