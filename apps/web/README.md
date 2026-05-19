# web

Next.js 16 App Router UI for devhub. Server components gate every page on a Better-Auth session; the browser only talks to this server, which proxies `/api/*` and `/trpc/*` to the in-cluster API service.

## Layout

```
apps/web/
├── src/
│   ├── app/                       App Router pages
│   │   ├── (landing)/             public landing + signup
│   │   ├── admin/                 platform admin panel
│   │   ├── app-instances/         deployed services
│   │   ├── environments/          tenant environments
│   │   ├── templates/             AppTemplate catalog + create form
│   │   ├── workspaces/            vscode-server workspaces
│   │   ├── login/                 sign-in / sign-up
│   │   └── settings/              user settings
│   ├── components/                shared client components (cmdk, shell, etc.)
│   ├── lib/                       session helpers, href builder, slugs
│   └── utils/trpc.ts              TanStack Query + tRPC client config
├── next.config.ts                 React Compiler + proxy rewrites
└── proxy.ts                       same-origin /api + /trpc rewrite
```

## Key wiring

**Same-origin proxy.** [`proxy.ts`](./proxy.ts) rewrites `/api/*` and `/trpc/*` at request time to the in-cluster API service URL. Browser sees one origin — no CORS surface.

**Session gating.** Every server component imports `requireSession()` from [`src/lib/session-server.ts`](./src/lib/session-server.ts), which calls `betterAuth.api.getSession()` server-side and redirects to `/login` on null. Client components get the session through TanStack Query.

**Adaptive polling.** [`src/utils/trpc.ts`](./src/utils/trpc.ts) sets `refetchInterval: 5_000` while any AppInstance is `Provisioning`, `30_000` otherwise. Saves ~80% of polls in the steady state.

**Shared UI primitives.** Buttons, cards, modals, tabs, etc. live in [`packages/ui`](../../packages/ui/). Imported as `@devhub/ui/components/...`.

**Types from the API.** `RouterOutputs` from [`packages/api`](../../packages/api/) gives every page inferred response types without manual interface mirroring.

## Development

`pnpm dev` runs `next dev --port 3001`. Hot-reload on source change.

`pnpm build` produces a standalone Next.js output for the [`web` subchart](../../packages/charts/devhub/charts/web/) deployment.

## Fonts

[Geist Sans and Geist Mono](https://vercel.com/font) loaded via [`next/font/google`](https://nextjs.org/docs/app/api-reference/components/font) in [`src/app/layout.tsx`](./src/app/layout.tsx). Exposed to Tailwind as `--font-geist-sans` / `--font-geist-mono`, chained behind system fonts in [`packages/ui/src/styles/globals.css`](../../packages/ui/src/styles/globals.css).
