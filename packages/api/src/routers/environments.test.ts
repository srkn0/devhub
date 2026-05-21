import { type Mock, beforeEach, describe, expect, it, vi } from "vitest";

// environments router reads members + environments from the DB and calls
// writeAudit. Mock all three so tests stay DB/K8s-free.
vi.mock("@devhub/db", () => ({
  default: {
    environment: { findUnique: vi.fn(), create: vi.fn() },
    organization: { create: vi.fn() },
    member: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
    },
    user: { findUnique: vi.fn() },
    // The create handler runs an array-form $transaction; the mock just
    // awaits each promise so the underlying *.create mocks are exercised.
    $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
  },
}));
vi.mock("../lib/audit", () => ({ writeAudit: vi.fn(async () => {}) }));

import prisma from "@devhub/db";
import { t } from "../index";
import { environmentsRouter } from "./environments";

const createCaller = t.createCallerFactory(environmentsRouter);

const envFindUnique = prisma.environment.findUnique as Mock;
const envCreate = prisma.environment.create as Mock;
const orgCreate = prisma.organization.create as Mock;
const memberFindFirst = prisma.member.findFirst as Mock;
const memberCreate = prisma.member.create as Mock;
const memberDelete = prisma.member.delete as Mock;
const userFindUnique = prisma.user.findUnique as Mock;
const dbTransaction = prisma.$transaction as Mock;

function ctxFor(user: { id: string; role?: string }) {
  return {
    auth: null,
    session: { user },
    log: undefined,
    k8sCustomObjects: {},
    k8sCoreV1: {},
    k8sAppsV1: {},
  } as never;
}

// The K8s client is not called in the member-management procedures, so we
// can pass an empty stub and rely solely on the Prisma mocks.

beforeEach(() => {
  vi.clearAllMocks();
  envFindUnique.mockResolvedValue({ envName: "alice", orgId: "org-1" });
});

// ---------------------------------------------------------------------------
// removeMember — fix #1
// ---------------------------------------------------------------------------
describe("environment.removeMember", () => {
  it("lets an owner remove a plain member", async () => {
    // caller is owner
    memberFindFirst
      .mockResolvedValueOnce({ id: "m-caller", role: "owner", organizationId: "org-1" })
      // target member
      .mockResolvedValueOnce({ id: "m-target", role: "member", organizationId: "org-1" });
    memberDelete.mockResolvedValue({});

    const caller = createCaller(ctxFor({ id: "user-1" }));
    await expect(
      caller.removeMember({ name: "alice", memberId: "m-target" }),
    ).resolves.toEqual({ removed: "m-target" });
    expect(memberDelete).toHaveBeenCalledWith({ where: { id: "m-target" } });
  });

  it("lets an admin remove a plain member", async () => {
    memberFindFirst
      .mockResolvedValueOnce({ id: "m-admin", role: "admin", organizationId: "org-1" })
      .mockResolvedValueOnce({ id: "m-target", role: "member", organizationId: "org-1" });
    memberDelete.mockResolvedValue({});

    const caller = createCaller(ctxFor({ id: "admin-user" }));
    await expect(
      caller.removeMember({ name: "alice", memberId: "m-target" }),
    ).resolves.toEqual({ removed: "m-target" });
  });

  it("forbids an admin from removing the owner", async () => {
    // caller is admin
    memberFindFirst
      .mockResolvedValueOnce({ id: "m-admin", role: "admin", organizationId: "org-1" })
      // target is the owner
      .mockResolvedValueOnce({ id: "m-owner", role: "owner", organizationId: "org-1" });

    const caller = createCaller(ctxFor({ id: "admin-user" }));
    await expect(
      caller.removeMember({ name: "alice", memberId: "m-owner" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(memberDelete).not.toHaveBeenCalled();
  });

  it("allows the owner to remove themselves (edge case — not typically reachable via UI but must not error)", async () => {
    // caller is owner, target is also owner (self-remove)
    memberFindFirst
      .mockResolvedValueOnce({ id: "m-owner", role: "owner", organizationId: "org-1" })
      .mockResolvedValueOnce({ id: "m-owner", role: "owner", organizationId: "org-1" });
    memberDelete.mockResolvedValue({});

    const caller = createCaller(ctxFor({ id: "owner-user" }));
    // The owner CAN remove the owner (themselves) — only non-owner callers are
    // blocked.
    await expect(
      caller.removeMember({ name: "alice", memberId: "m-owner" }),
    ).resolves.toEqual({ removed: "m-owner" });
  });
});

// ---------------------------------------------------------------------------
// addMember — fix #2
// ---------------------------------------------------------------------------
describe("environment.addMember", () => {
  it("lets an owner add a member with any role including owner", async () => {
    memberFindFirst
      .mockResolvedValueOnce({ id: "m-owner", role: "owner", organizationId: "org-1" })
      // no existing membership for target user
      .mockResolvedValueOnce(null);
    userFindUnique.mockResolvedValue({ id: "user-2", email: "bob@example.com" });
    memberCreate.mockResolvedValue({
      id: "m-new",
      role: "owner",
      user: { email: "bob@example.com" },
    });

    const caller = createCaller(ctxFor({ id: "user-1" }));
    await expect(
      caller.addMember({ name: "alice", email: "bob@example.com", role: "owner" }),
    ).resolves.toMatchObject({ role: "owner" });
  });

  it("lets an admin add a member with role 'member' or 'admin'", async () => {
    memberFindFirst
      .mockResolvedValueOnce({ id: "m-admin", role: "admin", organizationId: "org-1" })
      .mockResolvedValueOnce(null);
    userFindUnique.mockResolvedValue({ id: "user-2", email: "bob@example.com" });
    memberCreate.mockResolvedValue({
      id: "m-new",
      role: "admin",
      user: { email: "bob@example.com" },
    });

    const caller = createCaller(ctxFor({ id: "admin-user" }));
    await expect(
      caller.addMember({ name: "alice", email: "bob@example.com", role: "admin" }),
    ).resolves.toMatchObject({ role: "admin" });
  });

  it("forbids an admin from assigning the owner role", async () => {
    memberFindFirst.mockResolvedValueOnce({
      id: "m-admin",
      role: "admin",
      organizationId: "org-1",
    });
    userFindUnique.mockResolvedValue({ id: "user-2", email: "bob@example.com" });

    const caller = createCaller(ctxFor({ id: "admin-user" }));
    await expect(
      caller.addMember({ name: "alice", email: "bob@example.com", role: "owner" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(memberCreate).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// environment.create — orphan CR handling
//
// The cluster-scoped Environment CR is created before the DB transaction, so
// a crash in between can leave a CR with no DB row (orphan). create() must:
//   - adopt an orphan CR on AlreadyExists only when its spec.ownerEmail is
//     the caller's (no DB row → create DB rows anyway),
//   - refuse to adopt an orphan provisioned for a different user (CONFLICT),
//   - still CONFLICT when the CR has a backing DB row (genuine duplicate),
//   - delete the CR it just created if the DB transaction fails.
// ---------------------------------------------------------------------------
const ALREADY_EXISTS = { statusCode: 409, body: { reason: "AlreadyExists" } };

function createCtx(k8s: Record<string, unknown>) {
  return {
    auth: null,
    session: { user: { id: "user-1", email: "owner@example.com" } },
    log: undefined,
    k8sCustomObjects: k8s,
    k8sCoreV1: {},
    k8sAppsV1: {},
  } as never;
}

describe("environment.create — orphan CR handling", () => {
  it("adopts an orphan CR provisioned for the caller (AlreadyExists + no DB row)", async () => {
    // No DB Environment row exists, either at the pre-check or after the GET.
    envFindUnique.mockResolvedValue(null);
    orgCreate.mockResolvedValue({});
    memberCreate.mockResolvedValue({});
    envCreate.mockResolvedValue({});

    const createClusterCustomObject = vi.fn(async () => {
      throw ALREADY_EXISTS;
    });
    // Orphan CR carries the caller's own ownerEmail → safe to adopt.
    const getClusterCustomObject = vi.fn(async () =>
      ({ body: { spec: { ownerEmail: "owner@example.com" } } }) as never,
    );
    const deleteClusterCustomObject = vi.fn(async () => ({}) as never);

    const caller = createCaller(
      createCtx({ createClusterCustomObject, getClusterCustomObject, deleteClusterCustomObject }),
    );

    await expect(caller.create({ name: "orphaned" })).resolves.toEqual({
      name: "orphaned",
      ownerEmail: "owner@example.com",
    });
    // The orphan was GET-confirmed and the DB rows were written to adopt it.
    expect(getClusterCustomObject).toHaveBeenCalledTimes(1);
    expect(dbTransaction).toHaveBeenCalledTimes(1);
    expect(envCreate).toHaveBeenCalled();
    // It must NOT be deleted — adoption succeeded.
    expect(deleteClusterCustomObject).not.toHaveBeenCalled();
  });

  it("refuses to adopt an orphan CR provisioned for a different user", async () => {
    // No DB row, but the CR's spec.ownerEmail belongs to someone else — a
    // concurrent same-name create or a genuine cross-user orphan. Adopting it
    // would make the caller owner of an environment created under another
    // identity, and the original creator's compensating delete could destroy
    // it. Must CONFLICT instead.
    envFindUnique.mockResolvedValue(null);

    const createClusterCustomObject = vi.fn(async () => {
      throw ALREADY_EXISTS;
    });
    const getClusterCustomObject = vi.fn(async () =>
      ({ body: { spec: { ownerEmail: "someone-else@example.com" } } }) as never,
    );

    const caller = createCaller(
      createCtx({ createClusterCustomObject, getClusterCustomObject }),
    );

    await expect(caller.create({ name: "contested" })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    // Adoption refused before the DB transaction — no rows written.
    expect(dbTransaction).not.toHaveBeenCalled();
  });

  it("still CONFLICTs when the existing CR has a backing DB row (genuine duplicate)", async () => {
    // Pre-check returns null (race window), but the post-GET re-check finds a
    // DB row → genuine duplicate, must not adopt.
    envFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ envName: "taken", orgId: "org-9" });

    const createClusterCustomObject = vi.fn(async () => {
      throw ALREADY_EXISTS;
    });
    const getClusterCustomObject = vi.fn(async () => ({ body: {} }) as never);

    const caller = createCaller(
      createCtx({ createClusterCustomObject, getClusterCustomObject }),
    );

    await expect(caller.create({ name: "taken" })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect(dbTransaction).not.toHaveBeenCalled();
  });

  it("deletes the just-created CR when the DB transaction fails (compensating delete)", async () => {
    envFindUnique.mockResolvedValue(null);
    const createClusterCustomObject = vi.fn(async () => ({}) as never);
    const deleteClusterCustomObject = vi.fn(async () => ({}) as never);
    // DB transaction throws → the CR must be cleaned up so the name stays free.
    dbTransaction.mockRejectedValueOnce(new Error("db write failed"));

    const caller = createCaller(
      createCtx({ createClusterCustomObject, deleteClusterCustomObject }),
    );

    await expect(caller.create({ name: "doomed" })).rejects.toThrow("db write failed");
    expect(deleteClusterCustomObject).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      expect.any(String),
      "doomed",
    );
  });
});
