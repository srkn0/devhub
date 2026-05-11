"use client";

import { Button } from "@devhub/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@devhub/ui/components/card";
import { Input } from "@devhub/ui/components/input";
import { Label } from "@devhub/ui/components/label";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { trpc } from "@/utils/trpc";

export default function EnvironmentsClient() {
  const [showModal, setShowModal] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");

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
            <CardHeader><CardTitle>Create Environment</CardTitle></CardHeader>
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
                  <Button type="button" variant="outline" onClick={() => setShowModal(false)}>Cancel</Button>
                  <Button type="submit" disabled={createMutation.isPending}>
                    {createMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Create"}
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
            <CardHeader><CardTitle>Delete Environment</CardTitle></CardHeader>
            <CardContent>
              <p className="mb-4 text-sm">
                Delete <strong>{confirmDelete}</strong>? This will also delete the namespace and all resources inside it.
              </p>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setConfirmDelete(null)}>Cancel</Button>
                <Button
                  variant="destructive"
                  disabled={deleteMutation.isPending}
                  onClick={() => deleteMutation.mutate({ name: confirmDelete })}
                >
                  {deleteMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Delete"}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {environments.isLoading ? (
        <div className="flex justify-center py-8"><Loader2 className="h-8 w-8 animate-spin" /></div>
      ) : environments.data?.length === 0 ? (
        <p className="py-8 text-center text-muted-foreground">No environments yet. Create one above.</p>
      ) : (
        <div className="rounded border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b bg-muted/50">
                <th className="px-4 py-2 text-left font-medium">Name</th>
                <th className="px-4 py-2 text-left font-medium">Owner</th>
                <th className="px-4 py-2 text-left font-medium">Namespace</th>
                <th className="px-4 py-2 text-left font-medium">Phase</th>
                <th className="px-4 py-2 text-left font-medium">Created</th>
                <th className="px-4 py-2" />
              </tr>
            </thead>
            <tbody>
              {environments.data?.map((env) => (
                <tr key={env.name} className="border-b last:border-0">
                  <td className="px-4 py-2 font-mono">{env.name}</td>
                  <td className="px-4 py-2">{env.ownerEmail}</td>
                  <td className="px-4 py-2 font-mono">{env.namespaceName || "—"}</td>
                  <td className="px-4 py-2">
                    <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${
                      env.phase === "Ready" ? "bg-green-100 text-green-800"
                      : env.phase === "Provisioning" ? "bg-yellow-100 text-yellow-800"
                      : env.phase === "Terminating" ? "bg-red-100 text-red-800"
                      : "bg-gray-100 text-gray-800"
                    }`}>
                      {env.phase}
                    </span>
                  </td>
                  <td className="px-4 py-2">{new Date(env.createdAt).toLocaleDateString()}</td>
                  <td className="px-4 py-2 text-right">
                    <Button variant="ghost" size="icon" onClick={() => setConfirmDelete(env.name)}>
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
