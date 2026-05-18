import z from "zod";

// RFC 1123 DNS label: lowercase alphanumeric and hyphens, no leading or
// trailing hyphen, length 1-63 chars. Matches what kubectl accepts as the
// name of namespaced K8s objects (Deployments, Services, CRs, ...).
//
// 63 is the DNS label cap (also enforced by Kubernetes admission). We use
// the same upper bound as a defense-in-depth so a 1MB payload doesn't reach
// the apiserver to be rejected there.
const DNS_LABEL_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

// k8sName returns a Zod schema for any user-provided value that ends up as
// a Kubernetes resource name. Tighter than z.string() so we reject malformed
// payloads at the API boundary rather than letting them propagate.
export function k8sName(field = "name") {
  return z
    .string()
    .min(1, `${field} is required`)
    .max(63, `${field} exceeds the 63-char DNS label limit`)
    .regex(DNS_LABEL_RE, `${field} must be lowercase alphanumeric + hyphens (RFC 1123 label)`);
}

// Cuid for Prisma-generated user/member/org ids. We use cuid (not uuid) to
// match Better-Auth's default id generator.
export function cuid(field = "id") {
  return z.string().cuid(`${field} must be a CUID`);
}
