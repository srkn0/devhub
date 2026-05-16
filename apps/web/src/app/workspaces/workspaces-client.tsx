"use client";

import { Button } from "@devhub/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@devhub/ui/components/card";
import { Input } from "@devhub/ui/components/input";
import { Label } from "@devhub/ui/components/label";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Loader2, Plus, Trash2, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { trpc } from "@/utils/trpc";

export default function WorkspacesClient() {
  const [showModal, setShowModal] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [repos, setRepos] = useState<{ id: string; url: string }[]>([{ id: "0", url: "" }]);
  const [sshKey, setSshKey] = useState("");

  const workspaces = useQuery(trpc.workspace.list.queryOptions());

  const createMutation = useMutation(
    trpc.workspace.create.mutationOptions({
      onSuccess: () => {
        workspaces.refetch();
        setShowModal(false);
        resetForm();
        toast.success("Workspace created");
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  const deleteMutation = useMutation(
    trpc.workspace.delete.mutationOptions({
      onSuccess: (_, vars) => {
        workspaces.refetch();
        setConfirmDelete(null);
        toast.success(`Workspace "${vars.name}" deleted`);
      },
      onError: (err) => toast.error(err.message),
    }),
  );

  function resetForm() {
    setName("");
    setRepos([{ id: "0", url: "" }]);
    setSshKey("");
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const filteredRepos = repos.filter((r) => r.url.trim() !== "").map((r) => r.url);
    createMutation.mutate({ name, repos: filteredRepos, sshKey: sshKey.trim() || undefined });
  }

  return (
    <>
      <div className="mb-4 flex justify-end">
        <Button onClick={() => setShowModal(true)}>
          <Plus className="mr-2 h-4 w-4" /> New Workspace
        </Button>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <Card className="w-full max-w-lg">
            <CardHeader>
              <CardTitle>Create Workspace</CardTitle>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <Label htmlFor="ws-name">Name</Label>
                  <Input
                    id="ws-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="my-workspace"
                    pattern="[a-z0-9][a-z0-9-]*"
                    required
                  />
                </div>

                <div>
                  <Label>Repositories <span className="text-xs text-muted-foreground">(optional)</span></Label>
                  <div className="space-y-2">
                    {repos.map((repo, i) => (
                      <div key={repo.id} className="flex gap-2">
                        <Input
                          value={repo.url}
                          onChange={(e) => {
                            const next = [...repos];
                            next[i] = { ...next[i], url: e.target.value };
                            setRepos(next);
                          }}
                          placeholder="git@github.com:org/repo.git"
                          className="flex-1"
                        />
                        {repos.length > 1 && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={() => setRepos(repos.filter((_, j) => j !== i))}
                          >
                            <X className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    ))}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setRepos([...repos, { id: String(Date.now()), url: "" }])}
                    >
                      Add repo
                    </Button>
                  </div>
                </div>

                <div>
                  <Label htmlFor="ws-ssh-key">
                    SSH Private Key{" "}
                    <span className="text-xs text-muted-foreground">
                      (optional — required for private repos)
                    </span>
                  </Label>
                  <textarea
                    id="ws-ssh-key"
                    value={sshKey}
                    onChange={(e) => setSshKey(e.target.value)}
                    placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                    className="mt-1 w-full rounded-md border bg-transparent px-3 py-2 font-mono text-xs placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                    rows={4}
                  />
                </div>

                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => { setShowModal(false); resetForm(); }}
                  >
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
              <CardTitle>Delete Workspace</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="mb-4 text-sm">
                Delete <strong>{confirmDelete}</strong>? This will permanently destroy the workspace,
                including all data in the 20Gi volume.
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

      {workspaces.isLoading ? (
        <div className="flex justify-center py-8">
          <Loader2 className="h-8 w-8 animate-spin" />
        </div>
      ) : workspaces.data?.length === 0 ? (
        <p className="py-8 text-center text-muted-foreground">
          No workspaces yet.{" "}
          <button className="underline underline-offset-2" onClick={() => setShowModal(true)}>
            Create your first one.
          </button>
        </p>
      ) : (
        <div className="rounded border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                <th className="px-4 py-2 text-left font-medium">Name</th>
                <th className="px-4 py-2 text-left font-medium">Repos</th>
                <th className="px-4 py-2 text-left font-medium">Phase</th>
                <th className="px-4 py-2 text-left font-medium">URL</th>
                <th className="px-4 py-2 text-left font-medium">Created</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {workspaces.data?.map((ws) => (
                <tr key={ws.name} className="border-b hover:bg-muted/30">
                  <td className="px-4 py-2 font-mono">{ws.name}</td>
                  <td className="px-4 py-2 text-xs text-muted-foreground">
                    {ws.repos.length > 0 ? ws.repos.join(", ") : "—"}
                  </td>
                  <td className="px-4 py-2">
                    <span
                      className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${
                        ws.phase === "Ready"
                          ? "bg-green-100 text-green-800"
                          : ws.phase === "Provisioning"
                            ? "bg-yellow-100 text-yellow-800"
                            : ws.phase === "Failed"
                              ? "bg-red-100 text-red-800"
                              : "bg-gray-100 text-gray-800"
                      }`}
                    >
                      {ws.phase}
                    </span>
                  </td>
                  <td className="px-4 py-2">
                    {ws.url ? (
                      <a
                        href={ws.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs text-primary underline"
                      >
                        open
                      </a>
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </td>
                  <td className="px-4 py-2">{new Date(ws.createdAt).toLocaleDateString()}</td>
                  <td className="px-4 py-2 text-right">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      onClick={() => setConfirmDelete(ws.name)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
