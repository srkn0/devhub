import { type Mock, beforeEach, describe, expect, it, vi } from "vitest";

// environments router reads members + environments from the DB and calls
// writeAudit. Mock all three so tests stay DB/K8s-free.
vi.mock("@devhub/db", () => ({
  default: {
    environment: { findUnique: vi.fn() },
    member: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
    },
    user: { findUnique: vi.fn() },
  },
}));
vi.mock("../lib/audit", () => ({ writeAudit: vi.fn(async () => {}) }));

import prisma from "@devhub/db";
import { t } from "../index";
import { environmentsRouter } from "./environments";

const createCaller = t.createCallerFactory(environmentsRouter);

const envFindUnique = prisma.environment.findUnique as Mock;
const memberFindFirst = prisma.member.findFirst as Mock;
const memberCreate = prisma.member.create as Mock;
const memberDelete = prisma.member.delete as Mock;
const userFindUnique = prisma.user.findUnique as Mock;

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
