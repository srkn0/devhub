---
title: Web (apps/web)
description: Next.js App Router layout, RSC/client boundary, session flow, pages.
sidebar:
  order: 4
---

Next.js 16 App Router. The only thing the user's browser talks to. Every page-level route resolves to an RSC that gates on a Better-Auth session before rendering anything; the actual interactive UI is in client components ("use client") that the RSC mounts.

## The session split

There are two paths into Better-Auth from this app and they look almost identical but live at different layers:

| Caller | Imports | What it does |
|---|---|---|
| RSC pages, route handlers | `getServerSession()` from `@/lib/session-server` | One-shot fetch to `/api/auth/get-session` with the inbound cookie. No shared state. |
| Client components | `authClient.useSession()` from `@/lib/auth-client` | Subscribes to a module-scope nanostore so the React tree re-renders on session change. |

The RSC path used to call the React client's `getSession({ headers })`. Problem: Better-Auth's React client (`better-auth/react`) holds the session in a module-scope `nanostores` atom, and its `proxy.mjs` `onSuccess` hook can update that atom on every call. In a Node.js process shared by many concurrent users, that's a cross-request session-leak vector when an RSC handler reads arbitrary inbound headers. The direct fetch in `session-server.ts` has no such state.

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
    ├── auth/[...all]/        forwards Better-Auth requests (none, see below)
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

## proxy.ts (renamed from middleware.ts)

`src/proxy.ts` rewrites `/api/*` and `/trpc/*` to `process.env.SERVER_URL` at request time. The rewrite intentionally **does not** happen via `next.config.ts`'s `rewrites` field — the destination there is evaluated at build time and would bake in whatever `SERVER_URL` was set during `next build`. The chart sets `SERVER_URL` at runtime via Secret, so a baked-in destination would always be wrong in production.

The proxy also bypasses `/api/logs/*` because SSE streams must not be buffered by Next.js's rewrite layer. Those go through a dedicated route handler at `app/api/logs/[pod]/route.ts` that uses a direct `fetch` and pipes the upstream `ReadableStream`.

## The Shell

`src/components/shell/shell.tsx` mounts the sidebar + topbar around every page. It's split:

- `Shell` (outer): cheap — just `usePathname` + `useSession` to decide whether to render the chrome at all. Bare routes (`/login`, `/forgot-password`, `/reset-password`) return `children` directly.
- `ShelledLayout` (inner): owns the env-list query, drawer state, narrow-viewport detection. Only mounts for authenticated, non-bare routes.

This split means `/login` doesn't pay for `useQuery(environment.list)` or `useIsNarrow` even if a logged-in user briefly visits it.

## tRPC client

`src/utils/trpc.ts` constructs the `QueryClient` and tRPC proxy. The QueryClient defaults:

```ts
defaultOptions: {
  queries: {
    staleTime: 30_000,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  },
},
```

Without `staleTime`, every navigation re-fired every query on top of the per-list polling that already exists (5s while anything is `Provisioning`, 30s otherwise). The `QueryCache.onError` toasts errors via Sonner, except for a set of "expected" tRPC codes (`UNAUTHORIZED` → already redirecting; `BAD_REQUEST` → no-active-env empty state; `FORBIDDEN` → in-page admin gate; `NOT_FOUND` → in-page empty state) which would otherwise duplicate UI feedback.

## UI primitives

`@devhub/ui` ships shadcn-style components (`DhButton`, `DhCard`, `DhInput`, …) plus design tokens in `packages/ui/src/styles/globals.css`. The web app imports the globals via `apps/web/src/index.css`. There are a handful of CSS utility classes:

- `.dh-row-hover` and `.dh-row-hover-accent` — list-row hover treatments that work on `:hover` AND `:focus-visible`, replacing JS-driven `onMouseEnter`/`onMouseLeave` handlers that broke for keyboard users.
- `.dh-card-lift` — admin stat-tile hover (border + shadow + translate).
- `.dh-border-hover` — search-trigger border tint.
- `.dh-menu-item` — user-menu items, web-specific so it lives in `index.css`.

For keyboard activation of `<tr>` rows that have `onClick`, `src/lib/a11y.ts` exports `onActivateKey()` — a tiny wrapper that calls the handler on Enter or Space and matches the role="button" + tabIndex={0} ARIA pattern.

## Logs viewer

`src/components/logs-viewer.tsx` lists the pods for an AppInstance or Workspace (poll every 10s), then opens an `EventSource` against `/api/logs/:pod` for the selected pod. The Pause button only toggles client-side auto-scroll — the SSE stream stays open across pause/resume so no in-flight log lines are lost. The two cascading `useEffect`s that used to compute the default pod/container selection were replaced with derived state at render to avoid the "empty selection" flash on every pod-list refresh.
