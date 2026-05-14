# Multi-Member Environments (Slice 1.5) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each `DeveloperEnvironment` is backed by a Better Auth `Organization`; admins can add/remove members per environment from the web UI and CLI.

**Architecture:** The Better Auth `organization` plugin provides `Organization`, `Member`, and `Invitation` tables. A new `Environment` DB table links a K8s env name to its Better Auth org ID. All org/member mutations use Prisma directly (avoids session-context complexity for server-side admin operations). The web UI adds an inline member panel per environment row. The CLI gains `env members`, `env add-member`, and `env remove-member` commands.

**Tech Stack:** Better Auth `organization` plugin (`better-auth/plugins`), Prisma/PostgreSQL, tRPC `adminProcedure`, Next.js 15 / React, Cobra CLI (Go)

---

## Dev Environment Notes

- **DevSpace** syncs all local changes to the cluster live — no manual redeploys after code edits.
- **Web UI** is live at `https://aporoute.de` — use Playwright MCP for browser testing.
- **K8s MCP** available for cluster inspection.
- **Run migrations inside the server pod** (`server-devspace-*` in `devhub` namespace):
  ```bash
  # exec: ["sh", "-c", "cd /app/packages/db && pnpm db:migrate --name <name>"]
  # exec: ["sh", "-c", "cd /app/packages/db && pnpm db:generate"]
  ```

---

## Key Design Decisions

**Prisma-direct for server-side org ops:** `auth.api.createOrganization` makes the calling user the org owner, which requires the developer's session (not the admin's). Instead, we insert directly into the `organization` and `member` tables via Prisma, giving us full control over the owner assignment without session gymnastics. The data is in Better Auth's exact schema, so client-side `organizationClient` methods work against it transparently.

**`crypto.randomUUID()` for IDs:** Better Auth org/member IDs are plain strings. We use Node's built-in `crypto.randomUUID()` — no extra dependency, consistent format.

**`UserEnvironment` → `Environment`:** The old `UserEnvironment` had `@@unique([envName])` — one row per environment, not a join table. We replace it with a lean `Environment` model that only stores the `envName ↔ orgId` mapping. Membership lives in Better Auth's `member` table.

**No cascade in Prisma FK for org tables:** Better Auth manages the org tables. We delete `member` and `invitation` rows manually before deleting `organization` to avoid FK issues (since we own the deletion order).

---

## File Map

| Status | Path | Change |
|--------|------|--------|
| **Modify** | `packages/db/prisma/schema/auth.prisma` | Add `Organization`, `Member`, `Invitation` models + User relations |
| **Modify** | `packages/db/prisma/schema/platform.prisma` | Replace `UserEnvironment` with `Environment` |
| **Modify** | `packages/auth/src/index.ts` | Add `organization()` plugin |
| **Modify** | `packages/api/src/routers/environments.ts` | Org lifecycle in create/delete + new listMembers/addMember/removeMember procedures |
| **Modify** | `apps/web/src/lib/auth-client.ts` | Add `organizationClient()` plugin |
| **Modify** | `apps/web/src/app/environments/environments-client.tsx` | Add inline member panel per row |
| **Modify** | `apps/cli/cmd/env.go` | Add `members`, `add-member`, `remove-member` subcommands |

---

## Task 1: DB + Auth Foundation

**Files:**
- Modify: `packages/db/prisma/schema/auth.prisma`
- Modify: `packages/db/prisma/schema/platform.prisma`
- Modify: `packages/auth/src/index.ts`

- [ ] **Step 1.1: Add Organization, Member, Invitation models to auth.prisma**

Append to `packages/db/prisma/schema/auth.prisma` (after the existing models):

```prisma
model Organization {
  id          String       @id
  name        String
  slug        String?      @unique
  logo        String?
  metadata    String?
  createdAt   DateTime
  members     Member[]
  invitations Invitation[]

  @@map("organization")
}

model Member {
  id             String       @id
  organizationId String
  userId         String
  role           String
  createdAt      DateTime
  organization   Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  user           User         @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([organizationId])
  @@index([userId])
  @@map("member")
}

model Invitation {
  id             String       @id
  organizationId String
  email          String
  inviterId      String
  role           String?
  status         String
  expiresAt      DateTime
  createdAt      DateTime
  organization   Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)
  inviter        User         @relation("Inviter", fields: [inviterId], references: [id], onDelete: Cascade)

  @@index([organizationId])
  @@map("invitation")
}
```

Also add the back-relations to the `User` model in `auth.prisma`:

```prisma
model User {
  // ... existing fields ...
  sessions      Session[]
  accounts      Account[]
  apiKeys       ApiKey[]
  members       Member[]
  invitations   Invitation[] @relation("Inviter")  // <-- add these two lines
  // ...
}
```

- [ ] **Step 1.2: Replace UserEnvironment with Environment in platform.prisma**

Replace the entire contents of `packages/db/prisma/schema/platform.prisma` with:

```prisma
model AuditLog {
  id         String   @id @default(cuid())
  userId     String
  action     String
  resourceId String
  metadata   Json?
  createdAt  DateTime @default(now())

  @@index([userId])
  @@index([resourceId])
  @@map("audit_log")
}

model Environment {
  id      String @id @default(cuid())
  envName String @unique
  orgId   String @unique

  @@map("environment")
}
```

- [ ] **Step 1.3: Add organization() plugin to Better Auth**

In `packages/auth/src/index.ts`, update the import and plugins array:

```typescript
import { admin, organization } from "better-auth/plugins";
import { apiKey } from "@better-auth/api-key";
```

```typescript
    plugins: [admin(), organization(), apiKey({ enableSessionForAPIKeys: true })],
```

- [ ] **Step 1.4: Run migration inside server pod**

```bash
# Kubernetes MCP exec in server-devspace-* pod, namespace devhub:
# command: ["sh", "-c", "cd /app/packages/db && pnpm db:migrate --name slice1_5_org_members && pnpm db:generate"]
```

Expected: Migration creates `organization`, `member`, `invitation`, `environment` tables; drops `user_environment`. Prisma client regenerated.

- [ ] **Step 1.5: Type check**

```bash
cd /home/serkan/devhub/new/devhub
pnpm check-types
```

Expected: No TypeScript errors.

- [ ] **Step 1.6: Commit**

```bash
git add packages/db/prisma/ packages/auth/src/index.ts
git commit -m "feat(auth): add organization plugin + Environment table, drop UserEnvironment"
```

---

## Task 2: environments tRPC Router — org lifecycle + member procedures

**Files:**
- Modify: `packages/api/src/routers/environments.ts`

- [ ] **Step 2.1: Replace environments.ts with updated version**

Replace the entire contents of `packages/api/src/routers/environments.ts`:

```typescript
import prisma from "@devhub/db";
import { TRPCError } from "@trpc/server";
import { randomUUID } from "crypto";
import z from "zod";

import { adminProcedure, router } from "../index";
import { DEVENV_GROUP, DEVENV_PLURAL, DEVENV_VERSION } from "../k8s-constants";

interface DevEnvObject {
  metadata: { name: string; creationTimestamp: string };
  spec: { ownerEmail: string };
  status?: {
    phase?: string;
    namespaceName?: string;
    conditions?: Array<{ type: string; status: string }>;
  };
}

interface DevEnvList {
  items: DevEnvObject[];
}

export const environmentsRouter = router({
  list: adminProcedure.query(async ({ ctx }) => {
    try {
      const { body } = await ctx.k8sCustomObjects.listClusterCustomObject(
        DEVENV_GROUP,
        DEVENV_VERSION,
        DEVENV_PLURAL,
      );
      const list = body as unknown as DevEnvList;

      const envRecords = await prisma.environment.findMany({
        select: { envName: true, orgId: true },
      });
      const memberCounts = await prisma.member.groupBy({
        by: ["organizationId"],
        where: { organizationId: { in: envRecords.map((e) => e.orgId) } },
        _count: { id: true },
      });
      const countByOrg = Object.fromEntries(
        memberCounts.map((m) => [m.organizationId, m._count.id]),
      );
      const orgIdByEnv = Object.fromEntries(envRecords.map((e) => [e.envName, e.orgId]));

      return (list.items ?? []).map((item) => {
        const orgId = orgIdByEnv[item.metadata.name];
        return {
          name: item.metadata.name,
          ownerEmail: item.spec.ownerEmail,
          phase: item.status?.phase ?? "Unknown",
          namespaceName: item.status?.namespaceName ?? "",
          createdAt: item.metadata.creationTimestamp,
          memberCount: orgId ? (countByOrg[orgId] ?? 0) : 0,
        };
      });
    } catch (err) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Failed to list environments",
        cause: err,
      });
    }
  }),

  create: adminProcedure
    .input(
      z.object({
        name: z
          .string()
          .min(2)
          .max(40)
          .regex(/^[a-z0-9-]+$/, "Lowercase alphanumeric and hyphens only"),
        ownerEmail: z.string().email(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const existing = await prisma.environment.findUnique({
        where: { envName: input.name },
      });
      if (existing) {
        throw new TRPCError({
          code: "CONFLICT",
          message: `Environment "${input.name}" already exists`,
        });
      }

      const owner = await prisma.user.findUnique({ where: { email: input.ownerEmail } });
      if (!owner) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `No user found with email "${input.ownerEmail}"`,
        });
      }

      try {
        await ctx.k8sCustomObjects.createClusterCustomObject(
          DEVENV_GROUP,
          DEVENV_VERSION,
          DEVENV_PLURAL,
          {
            apiVersion: `${DEVENV_GROUP}/${DEVENV_VERSION}`,
            kind: "DeveloperEnvironment",
            metadata: { name: input.name },
            spec: { ownerEmail: input.ownerEmail },
          },
        );
      } catch (err) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to create environment in Kubernetes",
          cause: err,
        });
      }

      const orgId = randomUUID();
      await prisma.organization.create({
        data: { id: orgId, name: input.name, slug: input.name, createdAt: new Date() },
      });
      await prisma.member.create({
        data: {
          id: randomUUID(),
          organizationId: orgId,
          userId: owner.id,
          role: "owner",
          createdAt: new Date(),
        },
      });
      await prisma.environment.create({ data: { envName: input.name, orgId } });

      await prisma.auditLog.create({
        data: {
          userId: ctx.session.user.id,
          action: "env.create",
          resourceId: input.name,
          metadata: { ownerEmail: input.ownerEmail },
        },
      });

      return { name: input.name, ownerEmail: input.ownerEmail };
    }),

  delete: adminProcedure
    .input(z.object({ name: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      try {
        await ctx.k8sCustomObjects.deleteClusterCustomObject(
          DEVENV_GROUP,
          DEVENV_VERSION,
          DEVENV_PLURAL,
          input.name,
        );
      } catch (err: unknown) {
        if ((err as { statusCode?: number }).statusCode !== 404) {
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Failed to delete environment",
            cause: err,
          });
        }
      }

      const env = await prisma.environment.findUnique({ where: { envName: input.name } });
      if (env) {
        await prisma.member.deleteMany({ where: { organizationId: env.orgId } });
        await prisma.invitation.deleteMany({ where: { organizationId: env.orgId } });
        await prisma.organization.delete({ where: { id: env.orgId } });
        await prisma.environment.delete({ where: { envName: input.name } });
      }

      await prisma.auditLog.create({
        data: { userId: ctx.session.user.id, action: "env.delete", resourceId: input.name },
      });

      return { deleted: input.name };
    }),

  listMembers: adminProcedure
    .input(z.object({ name: z.string().min(1) }))
    .query(async ({ input }) => {
      const env = await prisma.environment.findUnique({ where: { envName: input.name } });
      if (!env) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Environment not found" });
      }

      const members = await prisma.member.findMany({
        where: { organizationId: env.orgId },
        include: { user: { select: { id: true, email: true, name: true } } },
        orderBy: { createdAt: "asc" },
      });

      return members.map((m) => ({
        memberId: m.id,
        userId: m.userId,
        email: m.user.email,
        name: m.user.name,
        role: m.role,
        createdAt: m.createdAt.toISOString(),
      }));
    }),

  addMember: adminProcedure
    .input(
      z.object({
        name: z.string().min(1),
        email: z.string().email(),
        role: z.enum(["owner", "admin", "member"]).default("member"),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const env = await prisma.environment.findUnique({ where: { envName: input.name } });
      if (!env) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Environment not found" });
      }

      const user = await prisma.user.findUnique({ where: { email: input.email } });
      if (!user) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: `No user found with email "${input.email}"`,
        });
      }

      const existing = await prisma.member.findFirst({
        where: { organizationId: env.orgId, userId: user.id },
      });
      if (existing) {
        throw new TRPCError({ code: "CONFLICT", message: `${input.email} is already a member` });
      }

      const member = await prisma.member.create({
        data: {
          id: randomUUID(),
          organizationId: env.orgId,
          userId: user.id,
          role: input.role,
          createdAt: new Date(),
        },
        include: { user: { select: { email: true, name: true } } },
      });

      await prisma.auditLog.create({
        data: {
          userId: ctx.session.user.id,
          action: "env.member.add",
          resourceId: input.name,
          metadata: { email: input.email, role: input.role },
        },
      });

      return { memberId: member.id, email: member.user.email, role: member.role };
    }),

  removeMember: adminProcedure
    .input(z.object({ name: z.string().min(1), memberId: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const env = await prisma.environment.findUnique({ where: { envName: input.name } });
      if (!env) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Environment not found" });
      }

      const member = await prisma.member.findFirst({
        where: { id: input.memberId, organizationId: env.orgId },
      });
      if (!member) {
        throw new TRPCError({ code: "NOT_FOUND", message: "Member not found in this environment" });
      }

      await prisma.member.delete({ where: { id: input.memberId } });

      await prisma.auditLog.create({
        data: {
          userId: ctx.session.user.id,
          action: "env.member.remove",
          resourceId: input.name,
          metadata: { memberId: input.memberId },
        },
      });

      return { removed: input.memberId };
    }),

  getStatus: adminProcedure
    .input(z.object({ name: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      try {
        const { body } = await ctx.k8sCustomObjects.getClusterCustomObject(
          DEVENV_GROUP,
          DEVENV_VERSION,
          DEVENV_PLURAL,
          input.name,
        );
        const obj = body as unknown as DevEnvObject;
        return {
          name: obj.metadata.name,
          phase: obj.status?.phase ?? "Unknown",
          namespaceName: obj.status?.namespaceName ?? "",
          conditions: obj.status?.conditions ?? [],
        };
      } catch (err: unknown) {
        if ((err as { statusCode?: number }).statusCode === 404) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Environment not found" });
        }
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", cause: err });
      }
    }),
});
```

- [ ] **Step 2.2: Type check**

```bash
pnpm check-types
```

Expected: No errors.

- [ ] **Step 2.3: Smoke test via curl (inside server pod)**

```bash
# exec inside server pod:
# command: ["sh", "-c", "curl -s 'http://localhost:3000/trpc/environment.list' -H 'x-api-key: <YOUR_API_KEY>'"]
```

Expected: Returns JSON with `memberCount` field on each environment.

- [ ] **Step 2.4: Commit**

```bash
git add packages/api/src/routers/environments.ts
git commit -m "feat(api): add org lifecycle to env create/delete + listMembers/addMember/removeMember"
```

---

## Task 3: Web UI — member panel per environment row

**Files:**
- Modify: `apps/web/src/lib/auth-client.ts`
- Modify: `apps/web/src/app/environments/environments-client.tsx`

- [ ] **Step 3.1: Add organizationClient to auth-client.ts**

Replace `apps/web/src/lib/auth-client.ts`:

```typescript
import { env } from "@devhub/env/web";
import { apiKeyClient } from "@better-auth/api-key/client";
import { createAuthClient } from "better-auth/react";
import { adminClient, organizationClient } from "better-auth/client/plugins";

export const authClient = createAuthClient({
  baseURL: env.NEXT_PUBLIC_SERVER_URL,
  plugins: [adminClient(), apiKeyClient(), organizationClient()],
});
```

- [ ] **Step 3.2: Replace environments-client.tsx with member panel version**

Replace the entire contents of `apps/web/src/app/environments/environments-client.tsx`:

```tsx
"use client";

import { Button } from "@devhub/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@devhub/ui/components/card";
import { Input } from "@devhub/ui/components/input";
import { Label } from "@devhub/ui/components/label";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Loader2, Plus, Trash2, UserPlus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { trpc } from "@/utils/trpc";

function MemberPanel({ envName }: { envName: string }) {
  const [addEmail, setAddEmail] = useState("");
  const [showAdd, setShowAdd] = useState(false);

  const members = useQuery(trpc.environment.listMembers.queryOptions({ name: envName }));

  const addMutation = useMutation(
    trpc.environment.addMember.mutationOptions({
      onSuccess: () => {
        members.refetch();
        setAddEmail("");
        setShowAdd(false);
        toast.success("Member added");
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const removeMutation = useMutation(
    trpc.environment.removeMember.mutationOptions({
      onSuccess: () => {
        members.refetch();
        toast.success("Member removed");
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  return (
    <div className="border-t bg-muted/30 px-4 py-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Members</span>
        <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setShowAdd((v) => !v)}>
          <UserPlus className="mr-1 h-3 w-3" /> Add
        </Button>
      </div>

      {showAdd && (
        <form
          className="mb-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            addMutation.mutate({ name: envName, email: addEmail });
          }}
        >
          <Input
            className="h-8 text-sm"
            type="email"
            placeholder="user@example.com"
            value={addEmail}
            onChange={(e) => setAddEmail(e.target.value)}
            required
          />
          <Button type="submit" size="sm" className="h-8" disabled={addMutation.isPending}>
            {addMutation.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : "Add"}
          </Button>
          <Button type="button" variant="ghost" size="sm" className="h-8" onClick={() => setShowAdd(false)}>
            Cancel
          </Button>
        </form>
      )}

      {members.isLoading ? (
        <div className="flex justify-center py-2">
          <Loader2 className="h-4 w-4 animate-spin" />
        </div>
      ) : members.data?.length === 0 ? (
        <p className="text-xs text-muted-foreground">No members yet.</p>
      ) : (
        <ul className="space-y-1">
          {members.data?.map((m) => (
            <li key={m.memberId} className="flex items-center justify-between rounded px-2 py-1 text-sm hover:bg-muted/50">
              <span>
                <span className="font-medium">{m.name}</span>
                <span className="ml-2 text-muted-foreground">{m.email}</span>
              </span>
              <div className="flex items-center gap-2">
                <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                  m.role === "owner" ? "bg-blue-100 text-blue-800"
                  : m.role === "admin" ? "bg-purple-100 text-purple-800"
                  : "bg-gray-100 text-gray-700"
                }`}>
                  {m.role}
                </span>
                {m.role !== "owner" && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6"
                    disabled={removeMutation.isPending}
                    onClick={() => removeMutation.mutate({ name: envName, memberId: m.memberId })}
                  >
                    <Trash2 className="h-3 w-3" />
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function EnvironmentsClient() {
  const [showModal, setShowModal] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [expandedEnv, setExpandedEnv] = useState<string | null>(null);

  const environments = useQuery(trpc.environment.list.queryOptions());

  const createMutation = useMutation(
    trpc.environment.create.mutationOptions({
      onSuccess: () => {
        environments.refetch();
        setShowModal(false);
        setNewName("");
        setNewEmail("");
        toast.success("Environment created");
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const deleteMutation = useMutation(
    trpc.environment.delete.mutationOptions({
      onSuccess: (_, vars) => {
        environments.refetch();
        setConfirmDelete(null);
        if (expandedEnv === vars.name) setExpandedEnv(null);
        toast.success(`Environment "${vars.name}" deleted`);
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  return (
    <>
      <div className="mb-4 flex justify-end">
        <Button onClick={() => setShowModal(true)}>
          <Plus className="mr-2 h-4 w-4" /> New Environment
        </Button>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <Card className="w-full max-w-md">
            <CardHeader>
              <CardTitle>Create Environment</CardTitle>
            </CardHeader>
            <CardContent>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  createMutation.mutate({ name: newName, ownerEmail: newEmail });
                }}
                className="space-y-4"
              >
                <div>
                  <Label htmlFor="env-name">Name</Label>
                  <Input
                    id="env-name"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="my-env (lowercase, hyphens)"
                    pattern="[a-z0-9-]+"
                    required
                  />
                </div>
                <div>
                  <Label htmlFor="env-email">Owner Email</Label>
                  <Input
                    id="env-email"
                    type="email"
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    placeholder="developer@example.com"
                    required
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="outline" onClick={() => setShowModal(false)}>
                    Cancel
                  </Button>
                  <Button type="submit" disabled={createMutation.isPending}>
                    {createMutation.isPending ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      "Create"
                    )}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>
        </div>
      )}

      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <Card className="w-full max-w-sm">
            <CardHeader>
              <CardTitle>Delete Environment</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="mb-4 text-sm">
                Delete <strong>{confirmDelete}</strong>? This will also delete the namespace, all
                resources inside it, and all members.
              </p>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setConfirmDelete(null)}>
                  Cancel
                </Button>
                <Button
                  variant="destructive"
                  disabled={deleteMutation.isPending}
                  onClick={() => deleteMutation.mutate({ name: confirmDelete })}
                >
                  {deleteMutation.isPending ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    "Delete"
                  )}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {environments.isLoading ? (
        <div className="flex justify-center py-8">
          <Loader2 className="h-8 w-8 animate-spin" />
        </div>
      ) : environments.data?.length === 0 ? (
        <p className="py-8 text-center text-muted-foreground">
          No environments yet. Create one above.
        </p>
      ) : (
        <div className="rounded border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                <th className="w-8 px-2 py-2" />
                <th className="px-4 py-2 text-left font-medium">Name</th>
                <th className="px-4 py-2 text-left font-medium">Owner</th>
                <th className="px-4 py-2 text-left font-medium">Namespace</th>
                <th className="px-4 py-2 text-left font-medium">Phase</th>
                <th className="px-4 py-2 text-left font-medium">Members</th>
                <th className="px-4 py-2 text-left font-medium">Created</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {environments.data?.map((env) => (
                <>
                  <tr
                    key={env.name}
                    className="cursor-pointer border-b hover:bg-muted/30"
                    onClick={() => setExpandedEnv(expandedEnv === env.name ? null : env.name)}
                  >
                    <td className="px-2 py-2 text-center text-muted-foreground">
                      {expandedEnv === env.name ? (
                        <ChevronDown className="h-3 w-3" />
                      ) : (
                        <ChevronRight className="h-3 w-3" />
                      )}
                    </td>
                    <td className="px-4 py-2 font-mono">{env.name}</td>
                    <td className="px-4 py-2">{env.ownerEmail}</td>
                    <td className="px-4 py-2 font-mono">{env.namespaceName || "—"}</td>
                    <td className="px-4 py-2">
                      <span
                        className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${
                          env.phase === "Ready"
                            ? "bg-green-100 text-green-800"
                            : env.phase === "Provisioning"
                              ? "bg-yellow-100 text-yellow-800"
                              : env.phase === "Terminating"
                                ? "bg-red-100 text-red-800"
                                : "bg-gray-100 text-gray-800"
                        }`}
                      >
                        {env.phase}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-muted-foreground">{env.memberCount}</td>
                    <td className="px-4 py-2">{new Date(env.createdAt).toLocaleDateString()}</td>
                    <td className="px-4 py-2 text-right" onClick={(e) => e.stopPropagation()}>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => setConfirmDelete(env.name)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </td>
                  </tr>
                  {expandedEnv === env.name && (
                    <tr key={`${env.name}-members`} className="border-b last:border-0">
                      <td colSpan={8} className="p-0">
                        <MemberPanel envName={env.name} />
                      </td>
                    </tr>
                  )}
                </>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
```

- [ ] **Step 3.3: Type check**

```bash
pnpm check-types
```

Expected: No errors.

- [ ] **Step 3.4: Verify in browser (Playwright MCP)**

Navigate to `https://aporoute.de/environments`. Expected:
- Table has a "Members" column showing member count
- Clicking a row expands it to show the member panel
- Member panel shows the owner
- "Add" button opens an inline email form
- Adding a valid email adds the member to the list
- Trash icon on non-owner members removes them

- [ ] **Step 3.5: Commit**

```bash
git add apps/web/src/lib/auth-client.ts apps/web/src/app/environments/environments-client.tsx
git commit -m "feat(web): add member panel to environments page (add/remove members)"
```

---

## Task 4: CLI — env member commands

**Files:**
- Modify: `apps/cli/cmd/env.go`

- [ ] **Step 4.1: Add members/add-member/remove-member subcommands to env.go**

Append before the `func init()` at the bottom of `apps/cli/cmd/env.go`:

```go
var envMembersCmd = &cobra.Command{
	Use:   "members <env-name>",
	Short: "List members of an environment",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		client, err := loadClient()
		if err != nil {
			return err
		}

		var members []struct {
			MemberID string `json:"memberId"`
			UserID   string `json:"userId"`
			Email    string `json:"email"`
			Name     string `json:"name"`
			Role     string `json:"role"`
			CreatedAt string `json:"createdAt"`
		}
		if err := client.Query("environment.listMembers", map[string]string{"name": args[0]}, &members); err != nil {
			return err
		}

		table := tablewriter.NewWriter(os.Stdout)
		table.SetHeader([]string{"Member ID", "Name", "Email", "Role"})
		table.SetBorder(false)
		for _, m := range members {
			table.Append([]string{m.MemberID, m.Name, m.Email, m.Role})
		}
		table.Render()
		return nil
	},
}

var envAddMemberCmd = &cobra.Command{
	Use:   "add-member <env-name>",
	Short: "Add a member to an environment",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		email, _ := cmd.Flags().GetString("email")
		if email == "" {
			return fmt.Errorf("--email is required")
		}
		role, _ := cmd.Flags().GetString("role")

		client, err := loadClient()
		if err != nil {
			return err
		}

		var result struct {
			MemberID string `json:"memberId"`
			Email    string `json:"email"`
			Role     string `json:"role"`
		}
		if err := client.Mutation("environment.addMember", map[string]string{
			"name":  args[0],
			"email": email,
			"role":  role,
		}, &result); err != nil {
			return err
		}

		fmt.Printf("Added %s to %q as %s\n", result.Email, args[0], result.Role)
		return nil
	},
}

var envRemoveMemberCmd = &cobra.Command{
	Use:   "remove-member <env-name>",
	Short: "Remove a member from an environment",
	Args:  cobra.ExactArgs(1),
	RunE: func(cmd *cobra.Command, args []string) error {
		memberID, _ := cmd.Flags().GetString("member-id")
		if memberID == "" {
			return fmt.Errorf("--member-id is required (get it from: devhub env members <name>)")
		}

		client, err := loadClient()
		if err != nil {
			return err
		}

		var result struct {
			Removed string `json:"removed"`
		}
		if err := client.Mutation("environment.removeMember", map[string]string{
			"name":     args[0],
			"memberId": memberID,
		}, &result); err != nil {
			return err
		}

		fmt.Printf("Removed member %s from %q\n", result.Removed, args[0])
		return nil
	},
}
```

Update `func init()` to register the new subcommands:

```go
func init() {
	envCreateCmd.Flags().String("owner-email", "", "Owner email (required)")
	envAddMemberCmd.Flags().String("email", "", "User email to add (required)")
	envAddMemberCmd.Flags().String("role", "member", "Role: owner, admin, or member")
	envRemoveMemberCmd.Flags().String("member-id", "", "Member ID to remove (required)")
	envCmd.AddCommand(envListCmd, envCreateCmd, envDeleteCmd, envMembersCmd, envAddMemberCmd, envRemoveMemberCmd)
}
```

- [ ] **Step 4.2: Build and vet**

```bash
cd /home/serkan/devhub/new/devhub/apps/cli
go build -o devhub-cli .
go vet ./...
```

Expected: Binary builds, no vet errors.

- [ ] **Step 4.3: Smoke test**

```bash
./devhub-cli env members <existing-env>
./devhub-cli env add-member <existing-env> --email serkan2b@live.de
./devhub-cli env members <existing-env>
./devhub-cli env remove-member <existing-env> --member-id <id-from-members-output>
```

Expected: Commands succeed; member appears and disappears in table output.

- [ ] **Step 4.4: Commit**

```bash
cd /home/serkan/devhub/new/devhub
git add apps/cli/cmd/env.go
git commit -m "feat(cli): add env members/add-member/remove-member subcommands"
```

---

## Verification

1. Create a new environment via web → it appears in the table with memberCount = 1 (the owner).
2. Expand the row → member panel shows the owner with `owner` badge, no trash icon on owner.
3. Add `serkan2b@live.de` via the panel → memberCount becomes 2.
4. Remove the added member → memberCount returns to 1.
5. CLI: `devhub env members <name>` shows the same data.
6. CLI: `devhub env add-member <name> --email serkan2b@live.de` → `devhub env members` shows 2.
7. Delete environment → org and all members are cleaned up (no orphan rows in `organization` or `member`).
