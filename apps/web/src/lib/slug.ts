/**
 * Slug rules used across devhub for any user-visible identifier that ends
 * up as a Kubernetes resource name (RFC 1123 DNS label):
 *   - lowercase alphanumeric and hyphens
 *   - max 63 chars (DNS label limit)
 *   - no leading or trailing hyphen
 *
 * Centralized so workspace/instance/template/env forms stay in sync.
 */

const SLUG_FILTER_RE = /[^a-z0-9-]/g;
export const SLUG_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;
export const SLUG_MAX_LENGTH = 63;

/**
 * Sanitizes raw input as the user types: lowercase, strip invalid chars,
 * truncate to the DNS label limit. Does NOT enforce the no-leading-hyphen
 * rule — that's a final-validation concern.
 */
export function slugify(input: string): string {
  return input.toLowerCase().replace(SLUG_FILTER_RE, "").slice(0, SLUG_MAX_LENGTH);
}

/** Strict validity check — use on submit. */
export function isValidSlug(input: string): boolean {
  return input.length > 0 && input.length <= SLUG_MAX_LENGTH && SLUG_RE.test(input);
}

/** Human-readable description of the slug rules, for hint text. */
export const SLUG_HINT = "Lowercase letters, digits and hyphens. Max 63 characters.";
