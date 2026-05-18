import type { CustomObjectsApi } from "@kubernetes/client-node";
import { TRPCError } from "@trpc/server";
import { describe, expect, it, vi } from "vitest";

import { enforceQuota } from "./tenancy";

// enforceQuota does one K8s LIST to count CRs in the namespace and refuses
// the create if the count is at or over the cap. The audit specifically
// flagged silent fall-through on LIST failure as a quota-bypass vector —
// the tests below pin both the happy path and the fail-loud retry path.

function mockK8s(behaviours: Array<{ items?: unknown[]; throw?: unknown }>): CustomObjectsApi {
  const calls = behaviours.slice();
  const listNamespacedCustomObject = vi.fn(async () => {
    const next = calls.shift();
    if (!next) throw new Error("test: ran out of mocked LIST responses");
    if (next.throw) throw next.throw;
    return { body: { items: next.items ?? [] } } as never;
  });
  return { listNamespacedCustomObject } as unknown as CustomObjectsApi;
}

const env = { envName: "alice", maxAppInstances: 3, maxWorkspaces: 5 };

describe("enforceQuota — happy path", () => {
  it("allows the write when count < cap", async () => {
    const k8s = mockK8s([{ items: [{}, {}] }]); // 2 < 3
    await expect(enforceQuota(k8s, env, "devhub-alice", "appInstance")).resolves.toBeUndefined();
  });

  it("treats a cap of 0 as unlimited (escape hatch for admins)", async () => {
    const unlimited = { ...env, maxAppInstances: 0 };
    const k8s = mockK8s([]); // never called
    await expect(enforceQuota(k8s, unlimited, "devhub-alice", "appInstance")).resolves.toBeUndefined();
  });
});

describe("enforceQuota — refusal at the cap", () => {
  it("throws FORBIDDEN when count == cap", async () => {
    const k8s = mockK8s([{ items: [{}, {}, {}] }]); // 3 == 3
    await expect(enforceQuota(k8s, env, "devhub-alice", "appInstance")).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("throws FORBIDDEN when count > cap (drift case)", async () => {
    const k8s = mockK8s([{ items: [{}, {}, {}, {}] }]); // 4 > 3
    await expect(enforceQuota(k8s, env, "devhub-alice", "appInstance")).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("error message names the env + the kind + the cap so the user can fix it", async () => {
    const k8s = mockK8s([{ items: [{}, {}, {}] }]);
    try {
      await enforceQuota(k8s, env, "devhub-alice", "appInstance");
      throw new Error("expected throw");
    } catch (err) {
      const trpc = err as TRPCError;
      expect(trpc.message).toContain("alice");
      expect(trpc.message).toContain("appInstance");
      expect(trpc.message).toContain("3");
    }
  });
});

describe("enforceQuota — fail-loud on LIST failure", () => {
  it("retries once on the first transient failure", async () => {
    const k8s = mockK8s([
      { throw: new Error("transient") },
      { items: [{}] }, // second attempt succeeds, well under cap
    ]);
    await expect(enforceQuota(k8s, env, "devhub-alice", "workspace")).resolves.toBeUndefined();
  });

  it("throws INTERNAL_SERVER_ERROR after a second failure (no silent bypass)", async () => {
    const k8s = mockK8s([
      { throw: new Error("transient 1") },
      { throw: new Error("transient 2") },
    ]);
    await expect(enforceQuota(k8s, env, "devhub-alice", "workspace")).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
    });
  });

  it("the INTERNAL_SERVER_ERROR carries the kind in the user-facing message", async () => {
    const k8s = mockK8s([
      { throw: new Error("apiserver 503") },
      { throw: new Error("apiserver 503") },
    ]);
    try {
      await enforceQuota(k8s, env, "devhub-alice", "workspace");
      throw new Error("expected throw");
    } catch (err) {
      const trpc = err as TRPCError;
      expect(trpc.message).toContain("workspace");
      expect(trpc.message).toContain("alice");
    }
  });
});
