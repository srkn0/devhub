"use client";

import { CopyButton } from "@devhub/ui/components/copy-button";
import { Tag } from "@devhub/ui/components/dh-atoms";
import { DhButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { DhInput } from "@devhub/ui/components/dh-input";
import { Icon, type IconName } from "@devhub/ui/components/icon";
import { PageHeader } from "@devhub/ui/components/page-header";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";
import { href } from "@/lib/href";
import { slugify } from "@/lib/slug";
import { trpc } from "@/utils/trpc";

export default function OnboardingClient({ userName, userEmail }: { userName: string; userEmail: string }) {
  const router = useRouter();
  const envs = useQuery(trpc.environment.list.queryOptions());
  const { refetch: refetchSession } = authClient.useSession();

  const createMutation = useMutation(
    trpc.environment.create.mutationOptions({
      onSuccess: async (env) => {
        // Refetch synchronously — we need the orgId off the fresh list to
        // setActive before navigating, so a fire-and-forget invalidate
        // wouldn't be enough here.
        const list = await envs.refetch();
        const fresh = list.data?.find((e) => e.name === env.name);
        if (fresh?.orgId) {
          try {
            await authClient.organization.setActive({ organizationId: fresh.orgId, organizationSlug: env.name });
            await refetchSession();
          } catch {
            // best effort — user can still navigate and pick it manually
          }
        }
        toast.success(`Created ${env.name}`);
        router.push(href.environment(env.name));
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const [createName, setCreateName] = useState("");

  return (
    <div style={{ maxWidth: 920, margin: "0 auto", display: "flex", flexDirection: "column", gap: 24 }}>
      <PageHeader
        eyebrow={`Welcome, ${userName.split(/\s+/)[0]}`}
        title="Let's get you set up"
        subtitle="devhub gives you isolated Kubernetes namespaces for development. Pick how you want to start."
      />

      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 16 }}>
        <OnboardingCard
          icon="users"
          title="I'm waiting for an invite"
          body="Ask your team lead to add you to their environment. They'll need your email below."
          accent
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              marginTop: 12,
              padding: "8px 10px",
              background: "var(--bg-sunken)",
              border: "1px solid var(--border)",
              borderRadius: 6,
            }}
          >
            <code style={{ flex: 1, minWidth: 0, fontSize: 12, fontFamily: "var(--font-mono)", overflow: "hidden", textOverflow: "ellipsis" }}>
              {userEmail}
            </code>
            <CopyButton text={userEmail} />
          </div>
        </OnboardingCard>

        <OnboardingCard icon="plus" title="Create my own environment" body="You'll be the owner. Other devs can be invited as admins or members.">
          <form
            style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 12 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (createName) createMutation.mutate({ name: createName });
            }}
          >
            <DhInput
              value={createName}
              onChange={(v) => setCreateName(slugify(v))}
              placeholder="my-env"
              mono
            />
            <DhButton type="submit" variant="primary" disabled={createMutation.isPending || !createName}>
              {createMutation.isPending ? "Creating…" : "Create environment"}
            </DhButton>
          </form>
        </OnboardingCard>

        <OnboardingCard icon="shuffle" title="Switch active environment" body="If you're already in one or more environments, switch to make it active.">
          {envs.isLoading ? (
            <div style={{ fontSize: 12.5, color: "var(--fg-subtle)", marginTop: 12 }}>Loading…</div>
          ) : (envs.data?.length ?? 0) === 0 ? (
            <div style={{ fontSize: 12.5, color: "var(--fg-subtle)", marginTop: 12 }}>
              You don&rsquo;t have any environments yet.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 12 }}>
              {envs.data?.slice(0, 5).map((e) => (
                <button
                  key={e.name}
                  type="button"
                  onClick={async () => {
                    if (!e.orgId) return;
                    try {
                      await authClient.organization.setActive({ organizationId: e.orgId, organizationSlug: e.name });
                      await refetchSession();
                      toast.success(`Switched to ${e.name}`);
                      router.push("/");
                    } catch {
                      toast.error("Failed to switch");
                    }
                  }}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 9,
                    padding: "8px 10px",
                    borderRadius: 6,
                    background: "var(--bg-sunken)",
                    border: "1px solid var(--border)",
                    textAlign: "left",
                    cursor: "pointer",
                  }}
                >
                  <Icon name="layers" size={13} color="var(--fg-subtle)" />
                  <span style={{ flex: 1, fontFamily: "var(--font-mono)", fontSize: 12.5 }}>{e.name}</span>
                  <Tag size="sm">{e.myRole}</Tag>
                </button>
              ))}
            </div>
          )}
        </OnboardingCard>
      </div>
    </div>
  );
}

function OnboardingCard({
  icon,
  title,
  body,
  accent,
  children,
}: {
  icon: IconName;
  title: string;
  body: string;
  accent?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <DhCard padding={18} style={{ display: "flex", flexDirection: "column", gap: 6, height: "100%" }}>
      <div
        style={{
          width: 40,
          height: 40,
          borderRadius: 10,
          background: accent ? "var(--accent-soft)" : "var(--bg-sunken)",
          color: accent ? "var(--accent)" : "var(--fg-muted)",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          marginBottom: 4,
        }}
      >
        <Icon name={icon} size={20} />
      </div>
      <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600, letterSpacing: "-0.01em" }}>{title}</h3>
      <p style={{ margin: 0, fontSize: 12.5, color: "var(--fg-muted)", lineHeight: 1.5 }}>{body}</p>
      {children}
    </DhCard>
  );
}
