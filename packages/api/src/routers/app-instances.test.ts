import { beforeEach, describe, expect, it, vi } from "vitest";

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
    // appInstance.create wraps [advisory lock + quota + K8s create] in an
    // interactive $transaction. The mock runs the callback with a tx stub
    // whose $executeRaw (the pg_advisory_xact_lock SELECT) is a no-op.
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ $executeRaw: vi.fn(async () => 1) }),
    ),
  },
}));
vi.mock("@devhub/auth/types", () => ({ getActiveOrgId: () => "org-1" }));
vi.mock("../lib/audit", () => ({ writeAudit: vi.fn(async () => {}) }));

import { t } from "../index";
import { writeAudit } from "../lib/audit";
import { appInstancesRouter } from "./app-instances";

const createCaller = t.createCallerFactory(appInstancesRouter);

// Clear call history between tests (the `writeAudit` "not called" assertions
// would otherwise see calls from earlier tests). clearAllMocks keeps the
// @devhub/db mock implementations intact.
beforeEach(() => {
  vi.clearAllMocks();
});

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

// Builds a context that has both k8sCustomObjects and k8sCoreV1 as real stubs
// (tenantCtx sets k8sCoreV1 to an empty object, which isn't spread-friendly).
function credentialsCtx(k8s: unknown, coreV1: unknown) {
  return {
    auth: null,
    session: { user: { id: "user-1" } },
    log: undefined,
    k8sCustomObjects: k8s,
    k8sCoreV1: coreV1,
    k8sAppsV1: {},
  } as never;
}

describe("appInstance.getCredentials", () => {
  it("verifies the AppInstance exists before reading the secret", async () => {
    // The instance does NOT exist in this namespace
    const getNamespacedCustomObject = vi.fn(async () => {
      throw { statusCode: 404 };
    });
    const readNamespacedSecret = vi.fn(async () => ({
      body: { data: { PASSWORD: Buffer.from("hunter2").toString("base64") } },
    }) as never);

    const caller = createCaller(
      credentialsCtx({ getNamespacedCustomObject }, { readNamespacedSecret }),
    );

    // Should reject with NOT_FOUND (instance not found), NOT return secret data.
    await expect(caller.getCredentials({ name: "nonexistent" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    // The secret read must never be attempted when the instance doesn't exist.
    expect(readNamespacedSecret).not.toHaveBeenCalled();
  });

  it("reads the credentials secret when the AppInstance exists", async () => {
    const getNamespacedCustomObject = vi.fn(async () =>
      ({
        body: {
          metadata: { name: "myapp", namespace: "ns" },
          spec: { templateRef: "tpl" },
          status: { credentialsSecret: "myapp-credentials" },
        },
      }) as never,
    );
    const readNamespacedSecret = vi.fn(async () =>
      ({
        body: {
          data: { PASSWORD: Buffer.from("hunter2").toString("base64") },
        },
      }) as never,
    );

    const caller = createCaller(
      credentialsCtx({ getNamespacedCustomObject }, { readNamespacedSecret }),
    );

    const result = await caller.getCredentials({ name: "myapp" });
    expect(result).toEqual([{ key: "PASSWORD", value: "hunter2", encoding: "utf8" }]);
    // Confirmed: secret was read after the instance was found.
    expect(readNamespacedSecret).toHaveBeenCalledTimes(1);
  });

  it("audits the credential read on the success path", async () => {
    const getNamespacedCustomObject = vi.fn(async () =>
      ({
        body: {
          metadata: { name: "myapp", namespace: "ns" },
          spec: { templateRef: "tpl" },
          status: { credentialsSecret: "myapp-credentials" },
        },
      }) as never,
    );
    const readNamespacedSecret = vi.fn(async () =>
      ({
        body: { data: { PASSWORD: Buffer.from("hunter2").toString("base64") } },
      }) as never,
    );

    const caller = createCaller(
      credentialsCtx({ getNamespacedCustomObject }, { readNamespacedSecret }),
    );

    await caller.getCredentials({ name: "myapp" });

    // Reading decoded secret material is the most sensitive read in the API —
    // it must leave an audit trail just like instance.logs.read does.
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "instance.credentials.read",
        resourceId: "myapp",
        organizationId: "org-1",
      }),
    );
  });

  it("does not audit a failed credential read (instance not found)", async () => {
    const getNamespacedCustomObject = vi.fn(async () => {
      throw { statusCode: 404 };
    });
    const caller = createCaller(
      credentialsCtx({ getNamespacedCustomObject }, { readNamespacedSecret: vi.fn() }),
    );

    await expect(caller.getCredentials({ name: "ghost" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(writeAudit).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// appInstance.create — the quota check + K8s create now run inside a Prisma
// interactive transaction holding a namespace advisory lock. The race itself
// can't be unit-tested deterministically; these tests pin that the happy path
// and the quota refusal still behave correctly through the transaction.
// ---------------------------------------------------------------------------
describe("appInstance.create — quota transaction", () => {
  it("creates the AppInstance inside the advisory-lock transaction", async () => {
    // Template GET (builtin source, accepts overrides), quota LIST (under cap),
    // then the CR create.
    const getClusterCustomObject = templateGet({ builtin: { preset: "redis" } });
    const listNamespacedCustomObject = vi.fn(async () => ({ body: { items: [] } }) as never);
    const createNamespacedCustomObject = vi.fn(async () => ({}) as never);

    const caller = createCaller(
      tenantCtx({
        getClusterCustomObject,
        listNamespacedCustomObject,
        createNamespacedCustomObject,
      }),
    );

    await expect(caller.create({ name: "cache", templateRef: "tpl" })).resolves.toEqual({
      name: "cache",
      namespace: "devhub-alice",
    });
    expect(createNamespacedCustomObject).toHaveBeenCalledTimes(1);
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "instance.create", resourceId: "cache" }),
    );
  });

  it("refuses with FORBIDDEN when the quota is already at the cap", async () => {
    const getClusterCustomObject = templateGet({ builtin: { preset: "redis" } });
    // 10 existing instances == maxAppInstances (10) from the env mock.
    const listNamespacedCustomObject = vi.fn(async () =>
      ({ body: { items: Array.from({ length: 10 }, () => ({})) } }) as never,
    );
    const createNamespacedCustomObject = vi.fn(async () => ({}) as never);

    const caller = createCaller(
      tenantCtx({
        getClusterCustomObject,
        listNamespacedCustomObject,
        createNamespacedCustomObject,
      }),
    );

    await expect(caller.create({ name: "cache", templateRef: "tpl" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    // The cap is enforced before the CR create runs.
    expect(createNamespacedCustomObject).not.toHaveBeenCalled();
  });
});
