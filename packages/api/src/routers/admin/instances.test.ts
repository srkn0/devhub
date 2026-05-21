import { beforeEach, describe, expect, it, vi } from "vitest";

// admin.instances.getByEnv reads a per-instance audit slice from the DB and
// the CR from K8s; the delete mutation writes an audit row. Stub the DB and
// writeAudit so the tests exercise only the router's own logic.
vi.mock("@devhub/db", () => ({
  default: {
    auditLog: { findMany: vi.fn() },
  },
}));
vi.mock("../../lib/audit", () => ({ writeAudit: vi.fn(async () => {}) }));

import prisma from "@devhub/db";

import { t } from "../../index";
import { writeAudit } from "../../lib/audit";
import { AUDIT_ACTIONS, AUDIT_PREFIX } from "../../lib/audit-actions";
import { instancesRouter } from "./instances";

const createCaller = t.createCallerFactory(instancesRouter);

beforeEach(() => {
  vi.clearAllMocks();
});

function adminCtx(k8s: unknown) {
  return {
    auth: null,
    session: { user: { id: "admin-1", role: "admin" } },
    log: undefined,
    k8sCustomObjects: k8s,
    k8sCoreV1: {},
    k8sAppsV1: {},
  } as never;
}

describe("admin.instances.getByEnv", () => {
  it("returns the instance audit slice — reader prefix matches writer actions", async () => {
    // Audit rows exactly as the writers emit them (instance.* actions).
    const rows = [
      { id: "a1", userId: "u", action: AUDIT_ACTIONS.instanceCreate, createdAt: new Date() },
      { id: "a2", userId: "u", action: AUDIT_ACTIONS.instanceRestart, createdAt: new Date() },
    ];
    // The mock applies the same prefix filter Prisma's `startsWith` would.
    // Regression: the reader filtered "appinstance." while writers emit
    // "instance." — the slice came back empty. A drift here fails this test.
    vi.mocked(prisma.auditLog.findMany).mockImplementation((async (args: {
      where: { action?: { startsWith?: string } };
    }) => {
      const prefix = args.where.action?.startsWith ?? "";
      return rows.filter((r) => r.action.startsWith(prefix));
    }) as never);

    const getNamespacedCustomObject = vi.fn(async () =>
      ({
        body: { metadata: { name: "inst" }, spec: { templateRef: "tpl" }, status: {} },
      }) as never,
    );

    const caller = createCaller(adminCtx({ getNamespacedCustomObject }));
    const result = await caller.getByEnv({ envName: "alice", name: "inst" });

    expect(result.recentAudit).toHaveLength(2);
    expect(result.recentAudit.map((r) => r.action)).toEqual([
      "instance.create",
      "instance.restart",
    ]);
  });

  it("queries the audit log with the canonical instance prefix", async () => {
    vi.mocked(prisma.auditLog.findMany).mockResolvedValue([] as never);
    const getNamespacedCustomObject = vi.fn(async () =>
      ({ body: { metadata: { name: "inst" }, spec: {}, status: {} } }) as never,
    );
    const caller = createCaller(adminCtx({ getNamespacedCustomObject }));
    await caller.getByEnv({ envName: "alice", name: "inst" });

    const where = (
      vi.mocked(prisma.auditLog.findMany).mock.calls[0]?.[0] as {
        where: { action: { startsWith: string } };
      }
    ).where;
    expect(where.action.startsWith).toBe(AUDIT_PREFIX.instance);
  });

  it("rejects a non-admin caller with FORBIDDEN", async () => {
    const caller = createCaller({
      auth: null,
      session: { user: { id: "user-1", role: "user" } },
      log: undefined,
      k8sCustomObjects: {},
      k8sCoreV1: {},
      k8sAppsV1: {},
    } as never);
    await expect(
      caller.getByEnv({ envName: "alice", name: "inst" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("admin.instances.delete", () => {
  it("deletes the CR and writes an admin audit row", async () => {
    const deleteNamespacedCustomObject = vi.fn(async () => ({}) as never);
    const caller = createCaller(adminCtx({ deleteNamespacedCustomObject }));

    await expect(caller.delete({ envName: "alice", name: "inst" })).resolves.toEqual({
      deleted: "inst",
    });
    expect(deleteNamespacedCustomObject).toHaveBeenCalledTimes(1);
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AUDIT_ACTIONS.adminInstanceDelete,
        resourceId: "inst",
      }),
    );
  });
});
