"use client";

import { EmptyState } from "@devhub/ui/components/dh-atoms";
import { DhButton } from "@devhub/ui/components/dh-button";
import { DhCard } from "@devhub/ui/components/dh-card";
import { PageHeader } from "@devhub/ui/components/page-header";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { TemplateForm, templateToFormInitial } from "@/components/template-form";
import { href } from "@/lib/href";
import { trpc } from "@/utils/trpc";

export default function EditTemplateClient({
  name,
  isAdmin,
  userId,
}: {
  name: string;
  isAdmin: boolean;
  userId: string;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const tpl = useQuery(trpc.appTemplate.get.queryOptions({ name }));
  const instances = useQuery(trpc.appInstance.list.queryOptions());

  const updateMutation = useMutation(
    trpc.appTemplate.update.mutationOptions({
      onSuccess: () => {
        toast.success("Template updated");
        queryClient.invalidateQueries({
          queryKey: trpc.appTemplate.get.queryKey({ name }),
        });
        queryClient.invalidateQueries({ queryKey: trpc.appTemplate.list.queryKey() });
        router.push(href.template(name));
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  if (tpl.isLoading) {
    return (
      <DhCard padding={32}>
        <EmptyState icon="template" title="Loading…" />
      </DhCard>
    );
  }
  if (tpl.error || !tpl.data) {
    return (
      <DhCard padding={32}>
        <EmptyState
          icon="template"
          title="Template not found"
          body={tpl.error?.message ?? "It might have been deleted."}
          action={
            <Link href="/templates" style={{ textDecoration: "none" }}>
              <DhButton>Back to catalog</DhButton>
            </Link>
          }
        />
      </DhCard>
    );
  }

  const t = tpl.data;

  // Built-ins are operator-managed (re-seeded on every restart); ownership is
  // enforced for non-admins. The API refuses the mutation server-side too.
  const canMutate = !t.builtin && (isAdmin || t.createdBy === userId);
  if (!canMutate) {
    return (
      <DhCard padding={32}>
        <EmptyState
          icon="template"
          title="This template can't be edited"
          body={
            t.builtin
              ? "Built-in templates are managed by the operator and re-seeded on every restart."
              : "Only an admin or the template's creator can edit it."
          }
          action={
            <Link href={href.template(name)} style={{ textDecoration: "none" }}>
              <DhButton>Back to template</DhButton>
            </Link>
          }
        />
      </DhCard>
    );
  }

  const initial = templateToFormInitial(t);
  const instanceCount = (instances.data ?? []).filter(
    (i) => i.templateRef === t.name,
  ).length;

  return (
    <div
      style={{
        maxWidth: 780,
        margin: "0 auto",
        display: "flex",
        flexDirection: "column",
        gap: 18,
      }}
    >
      <PageHeader
        title={`Edit ${t.displayName || t.name}`}
        subtitle="Changes apply to every instance built from this template."
        actions={
          <Link href={href.template(name)} style={{ textDecoration: "none" }}>
            <DhButton>Cancel</DhButton>
          </Link>
        }
      />
      {/*
        key on the template name forces a clean remount if `initial` changes
        identity — TemplateForm seeds ~19 useState fields from `initial` once
        at mount and never re-syncs them, so a stale form would otherwise
        survive a switch to a different template.
      */}
      <TemplateForm
        key={t.name}
        mode="edit"
        initial={initial}
        lockedSourceType={initial.sourceType}
        instanceCount={instanceCount}
        submitting={updateMutation.isPending}
        onSubmit={(input) => updateMutation.mutate(input)}
        onCancel={() => router.push(href.template(name))}
      />
    </div>
  );
}
