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

describe("cuid", () => {
  const schema = cuid("userId");

  it("accepts a realistic cuid", () => {
    expect(schema.safeParse("ckxyq0bv50000jz0c5qx9f3rk").success).toBe(true);
  });

  it("rejects a plain uuid", () => {
    expect(schema.safeParse("9b8d6c1e-7e5a-4b8e-9c1e-1f2a3b4c5d6e").success).toBe(false);
  });

  it("rejects an empty string", () => {
    expect(schema.safeParse("").success).toBe(false);
  });
});
