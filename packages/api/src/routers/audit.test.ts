import { TRPCError } from "@trpc/server";
import { type Mock, beforeEach, describe, expect, it, vi } from "vitest";

// audit.list resolves an org from envName, checks membership, then reads
// rows. Mock the prisma client so each test drives org resolution,
// membership, and the row query independently.
vi.mock("@devhub/db", () => ({
  default: {
    environment: { findUnique: vi.fn() },
    member: { findFirst: vi.fn() },
    auditLog: { findMany: vi.fn(), create: vi.fn() },
    user: { findMany: vi.fn() },
  },
}));

import prisma from "@devhub/db";
import { adminProcedure, router, t } from "../index";
import { auditRouter } from "./audit";

const createCaller = t.createCallerFactory(auditRouter);

const envFindUnique = prisma.environment.findUnique as Mock;
const memberFindFirst = prisma.member.findFirst as Mock;
const auditFindMany = prisma.auditLog.findMany as Mock;
const auditCreate = prisma.auditLog.create as Mock;
const userFindMany = prisma.user.findMany as Mock;

// auditRouter only reads ctx.session; nothing else on the context is touched.
function ctxFor(user: { id: string; role?: string }) {
  return { auth: null, session: { user }, log: undefined } as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  auditFindMany.mockResolvedValue([]);
  auditCreate.mockResolvedValue({});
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

// ---------------------------------------------------------------------------
// Denial-logging middleware — a FORBIDDEN/UNAUTHORIZED outcome on a gated
// procedure must write an `access.denied` audit row (best-effort) and still
// surface the original error to the caller.
// ---------------------------------------------------------------------------
const denialRouter = router({
  // adminProcedure carries denialAuditMiddleware; a non-admin caller is
  // rejected by the role check, which the middleware should log.
  adminOnly: adminProcedure.query(() => "ok"),
});
const createDenialCaller = t.createCallerFactory(denialRouter);

describe("denial-logging middleware", () => {
  it("writes an access.denied audit row when a non-admin hits an admin procedure", async () => {
    const caller = createDenialCaller(ctxFor({ id: "user-1" }));

    await expect(caller.adminOnly()).rejects.toMatchObject({ code: "FORBIDDEN" });

    expect(auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: "user-1",
          action: "access.denied",
          resourceId: "adminOnly",
        }),
      }),
    );
    // The denial metadata records which procedure was denied and the code.
    const row = auditCreate.mock.calls[0]![0] as {
      data: { metadata: { path: string; code: string } };
    };
    expect(row.data.metadata).toMatchObject({ path: "adminOnly", code: "FORBIDDEN" });
  });

  it("does not write a denial row when the caller is allowed through", async () => {
    const caller = createDenialCaller(ctxFor({ id: "admin-1", role: "admin" }));

    await expect(caller.adminOnly()).resolves.toBe("ok");
    expect(auditCreate).not.toHaveBeenCalled();
  });

  it("still surfaces the original FORBIDDEN even if the audit write fails", async () => {
    // A flaky audit insert must never change the response — writeAudit
    // swallows the DB error internally, the denial still propagates.
    auditCreate.mockRejectedValueOnce(new Error("db down"));
    const caller = createDenialCaller(ctxFor({ id: "user-1" }));

    await expect(caller.adminOnly()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
