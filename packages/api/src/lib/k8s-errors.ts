import { TRPCError } from "@trpc/server";

/** Shape of a @kubernetes/client-node HTTP error response. */
interface K8sError {
  statusCode?: number;
  body?: {
    reason?: string;
    code?: number;
    message?: string;
  };
}

function asK8sError(err: unknown): K8sError {
  return (err ?? {}) as K8sError;
}

export function isK8sNotFound(err: unknown): boolean {
  const e = asK8sError(err);
  return e.body?.reason === "NotFound" || e.statusCode === 404 || e.body?.code === 404;
}

export function isK8sAlreadyExists(err: unknown): boolean {
  const e = asK8sError(err);
  return e.body?.reason === "AlreadyExists" || e.statusCode === 409 || e.body?.code === 409;
}

export function isK8sForbidden(err: unknown): boolean {
  const e = asK8sError(err);
  return e.body?.reason === "Forbidden" || e.statusCode === 403 || e.body?.code === 403;
}

export function isK8sConflict(err: unknown): boolean {
  return asK8sError(err).body?.reason === "Conflict";
}

export function isK8sInvalid(err: unknown): boolean {
  const e = asK8sError(err);
  return e.body?.reason === "Invalid" || e.statusCode === 422;
}

interface WrapOpts {
  /** Human-readable message used when no specific code maps. */
  fallback: string;
  /** Override for NOT_FOUND wording (e.g. "AppInstance not found"). */
  notFoundMessage?: string;
  /** Override for CONFLICT wording (e.g. "AppInstance \"foo\" already exists"). */
  alreadyExistsMessage?: string;
}

/**
 * Map a Kubernetes API error to a TRPCError with a sanitized client message.
 *
 * The original error is preserved on `cause` so the logging middleware can
 * pick it up server-side — tRPC's default error formatter does not surface
 * `cause` to clients, so internal K8s details never leak past the API
 * boundary unless someone wires a custom formatter.
 */
export function k8sErrorToTRPC(err: unknown, opts: WrapOpts): TRPCError {
  if (isK8sNotFound(err)) {
    return new TRPCError({
      code: "NOT_FOUND",
      message: opts.notFoundMessage ?? "Resource not found",
      cause: err,
    });
  }
  if (isK8sAlreadyExists(err) || isK8sConflict(err)) {
    return new TRPCError({
      code: "CONFLICT",
      message: opts.alreadyExistsMessage ?? "Resource already exists",
      cause: err,
    });
  }
  if (isK8sForbidden(err)) {
    return new TRPCError({
      code: "FORBIDDEN",
      message: "Access denied",
      cause: err,
    });
  }
  if (isK8sInvalid(err)) {
    return new TRPCError({
      code: "BAD_REQUEST",
      message: "Invalid resource definition",
      cause: err,
    });
  }
  return new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: opts.fallback,
    cause: err,
  });
}
