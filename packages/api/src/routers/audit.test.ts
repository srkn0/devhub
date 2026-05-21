import { TRPCError } from "@trpc/server";
import { type Mock, beforeEach, describe, expect, it, vi } from "vitest";

// audit.list resolves an org from envName, checks membership, then reads
// rows. Mock the prisma client so each test drives org resolution,
// membership, and the row query independently.
vi.mock("@devhub/db", () => ({
  default: {
    environment: { findUnique: vi.fn() },
    member: { findFirst: vi.fn() },
    auditLog: { findMany: vi.fn() },
    user: { findMany: vi.fn() },
  },
}));

import prisma from "@devhub/db";
import { t } from "../index";
import { auditRouter } from "./audit";

const createCaller = t.createCallerFactory(auditRouter);

const envFindUnique = prisma.environment.findUnique as Mock;
const memberFindFirst = prisma.member.findFirst as Mock;
const auditFindMany = prisma.auditLog.findMany as Mock;
const userFindMany = prisma.user.findMany as Mock;

// auditRouter only reads ctx.session; nothing else on the context is touched.
function ctxFor(user: { id: string; role?: string }) {
  return { auth: null, session: { user }, log: undefined } as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  auditFindMany.mockResolvedValue([]);
  userFindMany.mockResolvedValue([]);
});

describe("audit.list authorization", () => {
  it("lets a member read the audit log of their own environment", async () => {
    envFindUnique.mockResolvedValue({ orgId: "org-1" });
    memberFindFirst.mockResolvedValue({ id: "m1" });
    const caller = createCaller(ctxFor({ id: "user-1" }));

    await caller.list({ envName: "alice" });

    expect(auditFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { organizationId: "org-1" } }),
    );
  });

  it("forbids a non-member from reading another environment's audit log", async () => {
    // user-1 asks for org-2's environment; they are not a member of org-2.
    envFindUnique.mockResolvedValue({ orgId: "org-2" });
    memberFindFirst.mockResolvedValue(null);
    const caller = createCaller(ctxFor({ id: "user-1" }));

    await expect(caller.list({ envName: "bob" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(auditFindMany).not.toHaveBeenCalled();
  });

  it("forbids a non-admin from reading the unscoped, cross-tenant audit log", async () => {
    const caller = createCaller(ctxFor({ id: "user-1" }));

    await expect(caller.list({})).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(auditFindMany).not.toHaveBeenCalled();
  });

  it("lets a platform admin read the unscoped, cross-tenant audit log", async () => {
    const caller = createCaller(ctxFor({ id: "admin-1", role: "admin" }));

    await caller.list({});

    expect(auditFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: undefined }),
    );
  });

  it("lets a platform admin read any environment without an org membership", async () => {
    envFindUnique.mockResolvedValue({ orgId: "org-2" });
    memberFindFirst.mockResolvedValue(null);
    const caller = createCaller(ctxFor({ id: "admin-1", role: "admin" }));

    await caller.list({ envName: "bob" });

    expect(auditFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { organizationId: "org-2" } }),
    );
    // The admin shortcut means membership is never even queried.
    expect(memberFindFirst).not.toHaveBeenCalled();
  });

  it("returns an empty page when the named environment does not exist", async () => {
    envFindUnique.mockResolvedValue(null);
    const caller = createCaller(ctxFor({ id: "user-1" }));

    const res = await caller.list({ envName: "ghost" });

    expect(res).toEqual({ entries: [], nextCursor: null });
    expect(auditFindMany).not.toHaveBeenCalled();
  });
});

// Guard against TRPCError being silently swapped for a plain throw.
describe("audit.list error type", () => {
  it("rejects unauthorized access with a TRPCError", async () => {
    const caller = createCaller(ctxFor({ id: "user-1" }));
    await expect(caller.list({})).rejects.toBeInstanceOf(TRPCError);
  });
});
