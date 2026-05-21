"use client";

import { DhButton } from "@devhub/ui/components/dh-button";
import { PageHeader } from "@devhub/ui/components/page-header";
import { useMutation } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { TemplateForm } from "@/components/template-form";
import { href } from "@/lib/href";
import { trpc } from "@/utils/trpc";

export default function NewTemplateClient() {
  const router = useRouter();

  const createMutation = useMutation(
    trpc.appTemplate.create.mutationOptions({
      onSuccess: (r) => {
        toast.success(`Template ${r.name} created`);
        router.push(href.template(r.name));
      },
      onError: (err) => toast.error(err.message),
    }),
  );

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
        title="New template"
        subtitle="Define a service developers can deploy. Choose a source type below."
        actions={
          <Link href="/templates" style={{ textDecoration: "none" }}>
            <DhButton>Cancel</DhButton>
          </Link>
        }
      />
      <TemplateForm
        mode="create"
        submitting={createMutation.isPending}
        onSubmit={(input) => createMutation.mutate(input)}
        onCancel={() => router.push("/templates")}
      />
    </div>
  );
}
