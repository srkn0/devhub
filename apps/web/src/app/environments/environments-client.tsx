"use client";

import { Button } from "@devhub/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@devhub/ui/components/card";
import { Input } from "@devhub/ui/components/input";
import { Label } from "@devhub/ui/components/label";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Loader2, Plus, Trash2, UserPlus, Zap } from "lucide-react";
import { Fragment, useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";
import { trpc } from "@/utils/trpc";

function MemberPanel({ envName, isManager }: { envName: string; isManager: boolean }) {
  const [addEmail, setAddEmail] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const { data: session } = authClient.useSession();
  const currentUserId = session?.user?.id;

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

  const leaveMutation = useMutation(
    trpc.environment.leaveEnvironment.mutationOptions({
      onSuccess: () => {
        members.refetch();
        toast.success(`Left ${envName}`);
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  return (
    <div className="border-t bg-muted/30 px-4 py-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Members
        </span>
        {isManager && (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs"
            onClick={() => setShowAdd((v) => !v)}
          >
            <UserPlus className="mr-1 h-3 w-3" /> Add
          </Button>
        )}
      </div>

      {isManager && showAdd && (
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
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8"
            onClick={() => setShowAdd(false)}
          >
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
          {members.data?.map((m) => {
            const isMe = m.userId === currentUserId;
            return (
              <li
                key={m.memberId}
                className="flex items-center justify-between rounded px-2 py-1 text-sm hover:bg-muted/50"
              >
                <span>
                  <span className="font-medium">{m.name ?? m.email}</span>
                  {isMe && (
                    <span className="ml-1 text-xs text-muted-foreground">(you)</span>
                  )}
                  <span className="ml-2 text-muted-foreground">{m.email}</span>
                </span>
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                      m.role === "owner"
                        ? "bg-blue-100 text-blue-800"
                        : m.role === "admin"
                          ? "bg-purple-100 text-purple-800"
                          : "bg-gray-100 text-gray-700"
                    }`}
                  >
                    {m.role}
                  </span>
                  {isMe && m.role !== "owner" && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-xs text-muted-foreground"
                      disabled={leaveMutation.isPending}
                      onClick={() => leaveMutation.mutate({ name: envName })}
                    >
                      Leave
                    </Button>
                  )}
                  {!isMe && isManager && m.role !== "owner" && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6"
                      disabled={removeMutation.isPending}
                      onClick={() =>
                        removeMutation.mutate({ name: envName, memberId: m.memberId })
                      }
                    >
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export default function EnvironmentsClient() {
  const [showModal, setShowModal] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [expandedEnv, setExpandedEnv] = useState<string | null>(null);
  const [activating, setActivating] = useState<string | null>(null);

  const { data: session } = authClient.useSession();
  const activeOrgId = (session as { activeOrganizationId?: string } | null)?.activeOrganizationId;

  const environments = useQuery(trpc.environment.list.queryOptions());

  const createMutation = useMutation(
    trpc.environment.create.mutationOptions({
      onSuccess: () => {
        environments.refetch();
        setShowModal(false);
        setNewName("");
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

  async function activate(orgId: string, envName: string) {
    setActivating(envName);
    try {
      await authClient.organization.setActive({ organizationId: orgId });
      await session?.refetch?.();
      toast.success(`Switched to ${envName}`);
    } catch {
      toast.error("Failed to switch environment");
    } finally {
      setActivating(null);
    }
  }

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
                  createMutation.mutate({ name: newName });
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
                    pattern="[a-z0-9][a-z0-9-]*[a-z0-9]"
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
          No environments yet.{" "}
          <button className="underline underline-offset-2" onClick={() => setShowModal(true)}>
            Create your first one.
          </button>
        </p>
      ) : (
        <div className="rounded border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                <th className="w-8 px-2 py-2" />
                <th className="px-4 py-2 text-left font-medium">Name</th>
                <th className="px-4 py-2 text-left font-medium">Your Role</th>
                <th className="px-4 py-2 text-left font-medium">Namespace</th>
                <th className="px-4 py-2 text-left font-medium">Phase</th>
                <th className="px-4 py-2 text-left font-medium">Members</th>
                <th className="px-4 py-2 text-left font-medium">Created</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {environments.data?.map((env) => {
                const isManager = env.myRole === "owner" || env.myRole === "admin";
                const isActive = env.orgId != null && env.orgId === activeOrgId;
                return (
                  <Fragment key={env.name}>
                    <tr
                      className={`cursor-pointer border-b hover:bg-muted/30 ${isActive ? "bg-primary/5" : ""}`}
                      onClick={() => setExpandedEnv(expandedEnv === env.name ? null : env.name)}
                    >
                      <td className="px-2 py-2 text-center text-muted-foreground">
                        {expandedEnv === env.name ? (
                          <ChevronDown className="h-3 w-3" />
                        ) : (
                          <ChevronRight className="h-3 w-3" />
                        )}
                      </td>
                      <td className="px-4 py-2 font-mono">
                        <span>{env.name}</span>
                        {isActive && (
                          <span className="ml-2 rounded-full bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary">
                            active
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2">
                        <span
                          className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${
                            env.myRole === "owner"
                              ? "bg-blue-100 text-blue-800"
                              : env.myRole === "admin"
                                ? "bg-purple-100 text-purple-800"
                                : "bg-gray-100 text-gray-700"
                          }`}
                        >
                          {env.myRole}
                        </span>
                      </td>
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
                      <td className="px-4 py-2">
                        {new Date(env.createdAt).toLocaleDateString()}
                      </td>
                      <td
                        className="px-4 py-2 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="flex items-center justify-end gap-1">
                          {!isActive && env.orgId && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 px-2 text-xs"
                              disabled={activating === env.name}
                              onClick={() => activate(env.orgId!, env.name)}
                            >
                              {activating === env.name ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Zap className="h-3 w-3" />
                              )}
                            </Button>
                          )}
                          {env.myRole === "owner" && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7"
                              onClick={() => setConfirmDelete(env.name)}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                    {expandedEnv === env.name && (
                      <tr className="border-b last:border-0">
                        <td colSpan={8} className="p-0">
                          <MemberPanel envName={env.name} isManager={isManager} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
