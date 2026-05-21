import type { Route } from "next";

/**
 * Typed href builders for every dynamic route in the app. Next.js typed
 * routes (`typedRoutes: true` in next.config.ts) refuse interpolated
 * strings, so without a helper every call site has to `as never`.
 *
 * Concentrating the casts here keeps the strict-type benefit at the
 * <Link> sites while routing the unsafety through one well-named edge.
 */
export const href = {
  appInstance(name: string): Route {
    return `/app-instances/${encodeURIComponent(name)}` as Route;
  },
  workspace(name: string): Route {
    return `/workspaces/${encodeURIComponent(name)}` as Route;
  },
  template(name: string): Route {
    return `/templates/${encodeURIComponent(name)}` as Route;
  },
  editTemplate(name: string): Route {
    return `/templates/${encodeURIComponent(name)}/edit` as Route;
  },
  environment(name: string): Route {
    return `/environments/${encodeURIComponent(name)}` as Route;
  },
  deployFromTemplate(name: string): Route {
    return `/app-instances/new?template=${encodeURIComponent(name)}` as Route;
  },
};
