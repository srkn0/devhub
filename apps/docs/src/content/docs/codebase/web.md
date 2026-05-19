---
title: Web (apps/web)
description: Next.js App Router layout, RSC/client boundary, session flow, pages.
sidebar:
  order: 4
---

Next.js 16 App Router. The only thing the user's browser talks to.

Every page-level route is a React Server Component that gates on a Better-Auth session before rendering anything. The actual interactive UI is in `"use client"` components that the RSC mounts.

## The session split

There are two paths into Better-Auth from this app. They look almost identical but live at different layers.

| Caller | Imports | What it does |
|---|---|---|
| RSC pages, route handlers | `getServerSession()` from `@/lib/session-server` | One-shot fetch to `/api/auth/get-session` with the inbound cookie. No shared state. |
| Client components | `authClient.useSession()` from `@/lib/auth-client` | Subscribes to a module-scope nanostore so the React tree re-renders on session change. |

The RSC path used to call the React client's `getSession({ headers })`. That broke under load. Better-Auth's React client holds the session in a module-scope `nanostores` atom, and its `proxy.mjs` `onSuccess` hook updates that atom on every call. In a Node.js process shared by many concurrent users, that's a cross-request session-leak vector when an RSC handler reads arbitrary inbound headers.

The direct fetch in session-server.ts has no such state.

## Routing model

```
src/app/
├── layout.tsx                root: <html>, <body>, <Providers>, <Shell>
├── error.tsx                 React error boundary; preserves the Shell
├── loading.tsx               Suspense fallback (skeleton card)
├── not-found.tsx             404
├── global-error.tsx          last-resort fallback that renders its own <html>
├── page.tsx                  /
├── dashboard.tsx             rendered by page.tsx (auth-gated)
├── dashboard-activity.tsx    extracted ActivityStream + ActivityGroup + ActivityRow
├── login/                    /login + LoginClient
├── forgot-password/          /forgot-password + ForgotPasswordClient
├── reset-password/           /reset-password + ResetPasswordClient
├── onboarding/               /onboarding (signed in but no org yet)
├── environments/             /environments + [name]
├── templates/                /templates + [name] + /new
├── app-instances/            /app-instances + [name] + /new
├── workspaces/               /workspaces + [name]
├── audit/                    /audit (admin only)
├── settings/                 /settings
├── admin/                    /admin/* (admin-gated layout.tsx redirects non-admins)
└── api/
    ├── auth/[...all]/        forwards Better-Auth requests
    ├── logs/[pod]/           SSE proxy — bypasses next.config rewrites so streaming isn't buffered
    └── health/               for the kubelet liveness probe
```

Each page-level RSC follows the same shape:

```ts
export default async function FooPage() {
  const session = await getServerSession();
  if (!session?.user) redirect("/login");
  return <FooClient />;
}
```

## proxy.ts

src/proxy.ts rewrites `/api/*` and `/trpc/*` to `process.env.SERVER_URL` at request time.

The rewrite intentionally does *not* go through the `rewrites` field in next.config.ts. The destination there is evaluated at build time, which would bake in whatever `SERVER_URL` was set during `next build`. The chart sets `SERVER_URL` at runtime via Secret, so a baked-in destination would always be wrong in production.

The proxy also bypasses `/api/logs/*`. SSE streams must not be buffered by Next.js's rewrite layer. Those go through a dedicated route handler at app/api/logs/[pod]/route.ts that uses a direct `fetch` and pipes the upstream `ReadableStream`.

## The Shell

src/components/shell/shell.tsx mounts the sidebar and topbar around every page. It's split deliberately:

- **`Shell`** (outer) — cheap. Just `usePathname` + `useSession` to decide whether to render the chrome at all. Bare routes (`/login`, `/forgot-password`, `/reset-password`) return `children` directly.
- **`ShelledLayout`** (inner) — owns the env-list query, drawer state, narrow-viewport detection. Only mounts for authenticated, non-bare routes.

This split means `/login` doesn't pay for `useQuery(environment.list)` or `useIsNarrow` even when a logged-in user briefly visits it.

## tRPC client

src/utils/trpc.ts constructs the QueryClient and tRPC proxy. The QueryClient defaults:

```ts
defaultOptions: {
  queries: {
    staleTime: 30_000,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  },
},
```

Without `staleTime`, every navigation re-fired every query — on top of the per-list polling that already exists (5 seconds while anything is `Provisioning`, 30 seconds otherwise).

The `QueryCache.onError` toasts errors via Sonner, with a few exceptions that have their own UI handling already:

- `UNAUTHORIZED` — we're already redirecting.
- `BAD_REQUEST` — no-active-env empty state.
- `FORBIDDEN` — in-page admin gate.
- `NOT_FOUND` — in-page empty state.

Without the exceptions, every one of those would double up with a toast on top of the page-level treatment.

## UI primitives

`@devhub/ui` ships shadcn-style components (`DhButton`, `DhCard`, `DhInput`, …) plus design tokens in packages/ui/src/styles/globals.css. The web app imports the globals via apps/web/src/index.css.

A handful of CSS utility classes the web app uses:

- `.dh-row-hover` / `.dh-row-hover-accent` — list-row hover treatments that work on `:hover` *and* `:focus-visible`. They replaced JS-driven `onMouseEnter` / `onMouseLeave` handlers that broke for keyboard users.
- `.dh-card-lift` — admin stat-tile hover (border + shadow + translate).
- `.dh-border-hover` — search-trigger border tint.
- `.dh-menu-item` — user-menu items. Web-specific, so it lives in index.css.

For keyboard activation of `<tr>` rows that have `onClick`, src/lib/a11y.ts exports `onActivateKey()`. Tiny wrapper that calls the handler on Enter or Space and matches the `role="button"` + `tabIndex={0}` pattern.

## Logs viewer

src/components/logs-viewer.tsx lists the pods for an AppInstance or Workspace (poll every 10 seconds), then opens an `EventSource` against `/api/logs/:pod` for the selected pod.

The Pause button only toggles client-side auto-scroll. The SSE stream stays open across pause / resume, so no in-flight log lines are lost.

The two cascading `useEffect`s that used to compute the default pod/container selection were replaced with derived state at render. The old shape had an "empty selection" flash on every pod-list refresh.
