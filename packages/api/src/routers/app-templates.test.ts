import { describe, expect, it, vi } from "vitest";

// writeAudit hits the DB (best-effort). Stub it so tests stay DB-free and we
// can assert the audit call shape directly.
vi.mock("../lib/audit", () => ({ writeAudit: vi.fn(async () => {}) }));

import { t } from "../index";
import { writeAudit } from "../lib/audit";
import { appTemplatesRouter } from "./app-templates";

const createCaller = t.createCallerFactory(appTemplatesRouter);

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

// adminProcedure only reads ctx.session.user + the k8s client; ctx.log is
// optional. Everything else can be a stub.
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

interface TemplateBody {
  metadata: { name: string; resourceVersion: string; labels?: Record<string, string> };
  spec: { source: Record<string, unknown>; needsPassword?: boolean };
}

function customTemplate(over?: Partial<TemplateBody>): TemplateBody {
  return {
    metadata: { name: "my-tpl", resourceVersion: "100" },
    spec: { source: { custom: { image: "nginx" } } },
    ...over,
  };
}

function mockK8s(opts: {
  get?: TemplateBody | { throw: unknown };
  patch?: "ok" | { throw: unknown };
}) {
  const getClusterCustomObject = vi.fn(async () => {
    if (opts.get && "throw" in opts.get) throw opts.get.throw;
    return { body: opts.get } as never;
  });
  const patchClusterCustomObject = vi.fn(async () => {
    if (opts.patch && typeof opts.patch === "object") throw opts.patch.throw;
    return {} as never;
  });
  return { getClusterCustomObject, patchClusterCustomObject };
}

const customInput = {
  sourceType: "custom" as const,
  name: "my-tpl",
  displayName: "My Template",
  image: "nginx:1.27",
};

describe("appTemplate.update", () => {
  it("refuses to edit a built-in template", async () => {
    const k8s = mockK8s({
      get: customTemplate({
        metadata: {
          name: "my-tpl",
          resourceVersion: "1",
          labels: { "devhub.srkn.me/builtin": "true" },
        },
      }),
    });
    const caller = createCaller(adminCtx(k8s));
    await expect(caller.update(customInput)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(k8s.patchClusterCustomObject).not.toHaveBeenCalled();
  });

  it("refuses to change the source type", async () => {
    const k8s = mockK8s({ get: customTemplate() }); // stored source = custom
    const caller = createCaller(adminCtx(k8s));
    await expect(
      caller.update({
        sourceType: "manifest",
        name: "my-tpl",
        displayName: "My Template",
        inline: "apiVersion: v1\nkind: ConfigMap",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(k8s.patchClusterCustomObject).not.toHaveBeenCalled();
  });

  it("replaces the whole spec with a leading optimistic-concurrency test op", async () => {
    const k8s = mockK8s({ get: customTemplate(), patch: "ok" });
    const caller = createCaller(adminCtx(k8s));
    await caller.update(customInput);

    expect(k8s.patchClusterCustomObject).toHaveBeenCalledTimes(1);
    const patch = callArgs(k8s.patchClusterCustomObject, 0)[4] as [PatchOp, PatchOp];
    expect(patch[0]).toEqual({
      op: "test",
      path: "/metadata/resourceVersion",
      value: "100",
    });
    expect(patch[1].op).toBe("replace");
    expect(patch[1].path).toBe("/spec");
    expect(patch[1].value).toMatchObject({
      displayName: "My Template",
      source: { custom: { image: "nginx:1.27" } },
    });
    expect(writeAudit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "template.update", resourceId: "my-tpl" }),
    );
  });

  it("preserves needsPassword from the stored template — the form omits it", async () => {
    const k8s = mockK8s({
      get: customTemplate({
        spec: { source: { custom: { image: "nginx" } }, needsPassword: true },
      }),
      patch: "ok",
    });
    const caller = createCaller(adminCtx(k8s));
    await caller.update(customInput);

    const patch = callArgs(k8s.patchClusterCustomObject, 0)[4] as [PatchOp, PatchOp];
    expect(patch[1].value).toMatchObject({ needsPassword: true });
  });

  it("maps a missing template to NOT_FOUND", async () => {
    const k8s = mockK8s({ get: { throw: { statusCode: 404 } } });
    const caller = createCaller(adminCtx(k8s));
    await expect(caller.update(customInput)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("maps a concurrent-edit conflict to CONFLICT", async () => {
    const k8s = mockK8s({
      get: customTemplate(),
      patch: { throw: { body: { reason: "Conflict" } } },
    });
    const caller = createCaller(adminCtx(k8s));
    await expect(caller.update(customInput)).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("appTemplate.create", () => {
  it("builds the spec from the discriminated input", async () => {
    const createClusterCustomObject = vi.fn(async () => ({}) as never);
    const caller = createCaller(adminCtx({ createClusterCustomObject }));
    await caller.create({
      sourceType: "helm",
      name: "podinfo",
      displayName: "Podinfo",
      repo: "oci://ghcr.io/stefanprodan/charts/podinfo",
    });
    const body = callArgs(createClusterCustomObject, 0)[3] as {
      spec: { displayName: string; source: { helm: { repo: string } } };
    };
    expect(body.spec.displayName).toBe("Podinfo");
    expect(body.spec.source.helm.repo).toBe("oci://ghcr.io/stefanprodan/charts/podinfo");
  });

  it("rejects Helm values that smuggle a raw manifest", async () => {
    const createClusterCustomObject = vi.fn(async () => ({}) as never);
    const caller = createCaller(adminCtx({ createClusterCustomObject }));
    await expect(
      caller.create({
        sourceType: "helm",
        name: "evil",
        displayName: "Evil",
        repo: "oci://ghcr.io/x/y",
        values: "apiVersion: v1\nkind: Secret",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(createClusterCustomObject).not.toHaveBeenCalled();
  });
});
