import { describe, expect, it, vi } from "vitest";

// tenantProcedure resolves the caller's environment via the DB + active-org
// helper; writeAudit hits the DB too. Stub all three so the test exercises
// only the update handler's own logic.
vi.mock("@devhub/db", () => ({
  default: {
    member: {
      findFirst: vi.fn(async () => ({ id: "m1", role: "member", organizationId: "org-1" })),
    },
    environment: {
      findUnique: vi.fn(async () => ({
        envName: "alice",
        orgId: "org-1",
        maxAppInstances: 10,
        maxWorkspaces: 10,
      })),
    },
  },
}));
vi.mock("@devhub/auth/types", () => ({ getActiveOrgId: () => "org-1" }));
vi.mock("../lib/audit", () => ({ writeAudit: vi.fn(async () => {}) }));

import { t } from "../index";
import { writeAudit } from "../lib/audit";
import { appInstancesRouter } from "./app-instances";

const createCaller = t.createCallerFactory(appInstancesRouter);

// vitest types a no-arg vi.fn's `.mock.calls` entries as the empty tuple `[]`,
// so indexing positional args needs a widening cast — centralized here.
function callArgs(fn: { mock: { calls: readonly unknown[][] } }, n: number): unknown[] {
  const args = fn.mock.calls[n];
  if (!args) {
    throw new Error(`expected mock to have been called at least ${n + 1} time(s)`);
  }
  return args;
}

type PatchOp = { op: string; path: string; value: unknown };

function tenantCtx(k8s: unknown) {
  return {
    auth: null,
    session: { user: { id: "user-1" } },
    log: undefined,
    k8sCustomObjects: k8s,
    k8sCoreV1: {},
    k8sAppsV1: {},
  } as never;
}

function instanceBody(spec: Record<string, unknown>) {
  return {
    body: { metadata: { name: "inst", resourceVersion: "7" }, spec },
  } as never;
}

// appInstance.update fetches the referenced AppTemplate to gate Helm/manifest
// sources — stub that GET with the desired source shape.
function templateGet(source: Record<string, unknown>) {
  return vi.fn(async () => ({ body: { spec: { source } } }) as never);
}

describe("appInstance.update", () => {
  it("replaces envOverrides while preserving templateRef and storage", async () => {
    const getNamespacedCustomObject = vi.fn(async () =>
      instanceBody({
        templateRef: "tpl",
        storage: "2Gi",
        envOverrides: [{ name: "OLD", value: "1" }],
      }),
    );
    const getClusterCustomObject = templateGet({ custom: { image: "nginx" } });
    const patchNamespacedCustomObject = vi.fn(async () => ({}) as never);
    const caller = createCaller(
      tenantCtx({
        getNamespacedCustomObject,
        getClusterCustomObject,
        patchNamespacedCustomObject,
      }),
    );

    await caller.update({ name: "inst", envOverrides: [{ name: "NEW", value: "2" }] });

    const patch = callArgs(patchNamespacedCustomObject, 0)[5] as [PatchOp, PatchOp];
    expect(patch[0]).toEqual({
      op: "test",
      path: "/metadata/resourceVersion",
      value: "7",
    });
    expect(patch[1]).toMatchObject({ op: "replace", path: "/spec" });
    expect(patch[1].value).toEqual({
      templateRef: "tpl",
      storage: "2Gi",
      envOverrides: [{ name: "NEW", value: "2" }],
    });
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "instance.update", resourceId: "inst" }),
    );
  });

  it("drops the envOverrides key entirely when cleared to an empty array", async () => {
    const getNamespacedCustomObject = vi.fn(async () =>
      instanceBody({ templateRef: "tpl", envOverrides: [{ name: "OLD", value: "1" }] }),
    );
    const getClusterCustomObject = templateGet({ custom: { image: "nginx" } });
    const patchNamespacedCustomObject = vi.fn(async () => ({}) as never);
    const caller = createCaller(
      tenantCtx({
        getNamespacedCustomObject,
        getClusterCustomObject,
        patchNamespacedCustomObject,
      }),
    );

    await caller.update({ name: "inst", envOverrides: [] });

    const patch = callArgs(patchNamespacedCustomObject, 0)[5] as [PatchOp, PatchOp];
    expect(patch[1].value).toEqual({ templateRef: "tpl" });
  });

  it("rejects env edits on a Helm-backed instance", async () => {
    const getNamespacedCustomObject = vi.fn(async () =>
      instanceBody({ templateRef: "tpl" }),
    );
    const getClusterCustomObject = templateGet({
      helm: { repo: "oci://ghcr.io/x/y" },
    });
    const patchNamespacedCustomObject = vi.fn(async () => ({}) as never);
    const caller = createCaller(
      tenantCtx({
        getNamespacedCustomObject,
        getClusterCustomObject,
        patchNamespacedCustomObject,
      }),
    );

    await expect(
      caller.update({ name: "inst", envOverrides: [{ name: "NEW", value: "2" }] }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(patchNamespacedCustomObject).not.toHaveBeenCalled();
  });

  it("maps a missing instance to NOT_FOUND", async () => {
    const getNamespacedCustomObject = vi.fn(async () => {
      throw { statusCode: 404 };
    });
    const caller = createCaller(tenantCtx({ getNamespacedCustomObject }));
    await expect(
      caller.update({ name: "inst", envOverrides: [] }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("rejects an invalid environment variable name", async () => {
    const caller = createCaller(tenantCtx({}));
    await expect(
      caller.update({ name: "inst", envOverrides: [{ name: "1bad", value: "x" }] }),
    ).rejects.toThrow();
  });
});
