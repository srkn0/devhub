import { describe, expect, it } from "vitest";

import {
  isK8sAlreadyExists,
  isK8sConflict,
  isK8sForbidden,
  isK8sInvalid,
  isK8sNotFound,
  k8sErrorToTRPC,
} from "./k8s-errors";

// Shape-of-a-real-error helpers — @kubernetes/client-node's HTTP errors look
// like { statusCode, body: { reason, code, message } } and the predicates
// have to recognise both the statusCode and the body.reason path. Test both.
const err = (overrides: { statusCode?: number; body?: Record<string, unknown> }) => overrides;

describe("isK8sNotFound", () => {
  it("recognises statusCode 404", () => {
    expect(isK8sNotFound(err({ statusCode: 404 }))).toBe(true);
  });
  it("recognises body.code 404", () => {
    expect(isK8sNotFound(err({ body: { code: 404 } }))).toBe(true);
  });
  it("recognises body.reason NotFound", () => {
    expect(isK8sNotFound(err({ body: { reason: "NotFound" } }))).toBe(true);
  });
  it("rejects unrelated errors", () => {
    expect(isK8sNotFound(err({ statusCode: 500 }))).toBe(false);
    expect(isK8sNotFound(err({ body: { reason: "InternalError" } }))).toBe(false);
    expect(isK8sNotFound(null)).toBe(false);
    expect(isK8sNotFound(undefined)).toBe(false);
    expect(isK8sNotFound(new Error("plain"))).toBe(false);
  });
});

describe("isK8sAlreadyExists", () => {
  it("recognises 409", () => {
    expect(isK8sAlreadyExists(err({ statusCode: 409 }))).toBe(true);
    expect(isK8sAlreadyExists(err({ body: { code: 409 } }))).toBe(true);
  });
  it("recognises body.reason AlreadyExists", () => {
    expect(isK8sAlreadyExists(err({ body: { reason: "AlreadyExists" } }))).toBe(true);
  });
  it("rejects others", () => {
    expect(isK8sAlreadyExists(err({ statusCode: 404 }))).toBe(false);
    expect(isK8sAlreadyExists(err({ body: { reason: "Conflict" } }))).toBe(false);
  });
});

describe("isK8sConflict", () => {
  it("recognises body.reason Conflict", () => {
    expect(isK8sConflict(err({ body: { reason: "Conflict" } }))).toBe(true);
  });
  it("does NOT swallow AlreadyExists (different reason)", () => {
    expect(isK8sConflict(err({ body: { reason: "AlreadyExists" } }))).toBe(false);
  });
});

describe("isK8sForbidden", () => {
  it("recognises 403 and reason Forbidden", () => {
    expect(isK8sForbidden(err({ statusCode: 403 }))).toBe(true);
    expect(isK8sForbidden(err({ body: { reason: "Forbidden" } }))).toBe(true);
  });
});

describe("isK8sInvalid", () => {
  it("recognises 422 and reason Invalid", () => {
    expect(isK8sInvalid(err({ statusCode: 422 }))).toBe(true);
    expect(isK8sInvalid(err({ body: { reason: "Invalid" } }))).toBe(true);
  });
});

describe("k8sErrorToTRPC", () => {
  it("maps NotFound to TRPC NOT_FOUND with the override message", () => {
    const wrapped = k8sErrorToTRPC(err({ statusCode: 404 }), {
      fallback: "Failed",
      notFoundMessage: "Workspace not found",
    });
    expect(wrapped.code).toBe("NOT_FOUND");
    expect(wrapped.message).toBe("Workspace not found");
  });

  it("falls back to a generic message when no override is supplied", () => {
    const wrapped = k8sErrorToTRPC(err({ statusCode: 404 }), { fallback: "Failed" });
    expect(wrapped.code).toBe("NOT_FOUND");
    expect(wrapped.message).toBe("Resource not found");
  });

  it("maps 409/Conflict to TRPC CONFLICT", () => {
    expect(k8sErrorToTRPC(err({ statusCode: 409 }), { fallback: "Failed" }).code).toBe("CONFLICT");
    expect(k8sErrorToTRPC(err({ body: { reason: "Conflict" } }), { fallback: "Failed" }).code).toBe("CONFLICT");
  });

  it("maps 403 to TRPC FORBIDDEN", () => {
    expect(k8sErrorToTRPC(err({ statusCode: 403 }), { fallback: "Failed" }).code).toBe("FORBIDDEN");
  });

  it("maps 422 to TRPC BAD_REQUEST", () => {
    expect(k8sErrorToTRPC(err({ statusCode: 422 }), { fallback: "Failed" }).code).toBe("BAD_REQUEST");
  });

  it("maps anything else to INTERNAL_SERVER_ERROR with the fallback", () => {
    const wrapped = k8sErrorToTRPC(err({ statusCode: 503 }), { fallback: "Cluster is on fire" });
    expect(wrapped.code).toBe("INTERNAL_SERVER_ERROR");
    expect(wrapped.message).toBe("Cluster is on fire");
  });

  it("preserves the original error fields on cause so server-side logs see them", () => {
    const original = err({ statusCode: 503, body: { message: "etcd unavailable" } });
    const wrapped = k8sErrorToTRPC(original, { fallback: "Failed" });
    // TRPCError wraps non-Error causes in an UnknownCauseError, so identity
    // doesn't hold — match the carried fields instead.
    expect(wrapped.cause).toMatchObject({
      statusCode: 503,
      body: { message: "etcd unavailable" },
    });
  });
});
