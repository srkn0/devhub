import prisma from "@devhub/db";

interface WriteAuditOpts {
  userId: string;
  /** Active org for tenant-scoped actions. Null/undefined for cluster-scoped
   *  ones (template create/delete/update, environment.create). */
  organizationId?: string | null;
  action: string;
  resourceId: string;
  metadata?: Record<string, unknown>;
}

/**
 * writeAudit centralizes audit-log inserts so every mutation routes through
 * the same code path:
 *
 *   - Wraps the Prisma insert in a try/catch so a DB blip never fails the
 *     surrounding request (audit is best-effort, not transactional with the
 *     K8s API call — the agent flagged this as a known gap; a proper outbox
 *     pattern would land in a separate change).
 *   - Always records organizationId when available, so per-env audit
 *     filtering doesn't have to parse `envName` back out of metadata.
 *   - Logs failures to stderr so we at least notice in the operator logs.
 */
export async function writeAudit(opts: WriteAuditOpts): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        userId: opts.userId,
        organizationId: opts.organizationId ?? null,
        action: opts.action,
        resourceId: opts.resourceId,
        metadata: (opts.metadata ?? {}) as never,
      },
    });
  } catch (err) {
    console.error("[audit] write failed", {
      action: opts.action,
      resourceId: opts.resourceId,
      err: (err as Error).message,
    });
  }
}
