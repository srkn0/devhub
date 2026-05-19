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

// Validator for Better-Auth and Prisma-generated row ids (User, Member,
// Organization, Session, …). Better-Auth's default id generator is
// nanoid-style: ~20-40 chars from [A-Za-z0-9_-]. We previously called this
// `cuid()` and used z.string().cuid() — wrong, those IDs aren't CUIDs and
// it broke /admin/users/<id>. Keep the function name `cuid` to avoid a
// rename across every call site; only the regex changes.
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
export function cuid(field = "id") {
  return z
    .string()
    .min(8, `${field} is too short`)
    .max(64, `${field} is too long`)
    .regex(ID_RE, `${field} must be a row id (alphanumeric + _- only)`);
}
