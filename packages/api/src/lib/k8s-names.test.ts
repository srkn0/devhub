import { describe, expect, it } from "vitest";

import { cuid, k8sName } from "./k8s-names";

describe("k8sName", () => {
  const schema = k8sName();

  it("accepts lowercase + digits + internal hyphens", () => {
    expect(schema.safeParse("postgres").success).toBe(true);
    expect(schema.safeParse("pg-alpha").success).toBe(true);
    expect(schema.safeParse("pg-001-foo").success).toBe(true);
    expect(schema.safeParse("a").success).toBe(true);
  });

  it("rejects empty / too long", () => {
    expect(schema.safeParse("").success).toBe(false);
    expect(schema.safeParse("a".repeat(64)).success).toBe(false);
  });

  it("rejects leading or trailing hyphen", () => {
    expect(schema.safeParse("-pg").success).toBe(false);
    expect(schema.safeParse("pg-").success).toBe(false);
    expect(schema.safeParse("-").success).toBe(false);
  });

  it("rejects uppercase, underscores, dots", () => {
    expect(schema.safeParse("Postgres").success).toBe(false);
    expect(schema.safeParse("pg_alpha").success).toBe(false);
    expect(schema.safeParse("pg.alpha").success).toBe(false);
  });

  it("exactly 63 chars is the upper boundary", () => {
    expect(schema.safeParse("a".repeat(63)).success).toBe(true);
    expect(schema.safeParse("a".repeat(64)).success).toBe(false);
  });

  it("error message includes the field name passed in", () => {
    const named = k8sName("templateRef");
    const result = named.safeParse("-bad");
    expect(result.success).toBe(false);
    if (!result.success) {
      const messages = result.error.issues.map((i) => i.message).join(" ");
      expect(messages).toContain("templateRef");
    }
  });
});

describe("cuid (row id)", () => {
  const schema = cuid("userId");

  it("accepts a Better-Auth nanoid-style id", () => {
    // sUEHk3cDiHnaXtD1e2uQfbyrFYyYDbmf — actual id format the broken
    // /admin/users/<id> page surfaced. 32 chars, mixed alphanumeric.
    expect(schema.safeParse("sUEHk3cDiHnaXtD1e2uQfbyrFYyYDbmf").success).toBe(true);
  });

  it("accepts a legacy cuid too", () => {
    expect(schema.safeParse("ckxyq0bv50000jz0c5qx9f3rk").success).toBe(true);
  });

  it("rejects an empty string", () => {
    expect(schema.safeParse("").success).toBe(false);
  });

  it("rejects an id that's far too short", () => {
    expect(schema.safeParse("abc").success).toBe(false);
  });

  it("rejects an id with disallowed characters (no slashes / dots)", () => {
    expect(schema.safeParse("abc.def/ghi-jkl-mno-pqr").success).toBe(false);
  });
});
