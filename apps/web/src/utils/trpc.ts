import type { AppRouter } from "@devhub/api/routers/index";
import { QueryCache, QueryClient } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink, TRPCClientError } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { toast } from "sonner";

// tRPC codes whose toast we suppress at the cache level. These are codes the
// app already handles through redirects, empty states, or in-line feedback,
// so a global toast would just create duplicate noise on every page load:
//   UNAUTHORIZED  → router redirects to /login
//   BAD_REQUEST   → typically "no active environment" handled by NoActiveEnv
//   FORBIDDEN     → handled in-page (admin gate, no-membership, etc.)
//   NOT_FOUND     → handled in-page ("Template not found" empty state)
const SILENT_TRPC_CODES = new Set([
  "UNAUTHORIZED",
  "BAD_REQUEST",
  "FORBIDDEN",
  "NOT_FOUND",
]);

function trpcCode(error: unknown): string | null {
  if (error instanceof TRPCClientError) {
    return (error.data as { code?: string } | null)?.code ?? null;
  }
  return null;
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // 30s of grace before a cached query is considered stale. Most
      // pages keep the same data resident across navigation (sidebar
      // env list, dashboard, CmdK, etc.) and several lists already
      // poll on their own refetchInterval. Without a staleTime, every
      // remount re-fires the query on top of the polling.
      staleTime: 30_000,
      // Keep cache warm for 5 minutes after the last subscriber
      // unmounts so back-navigation feels instant.
      gcTime: 5 * 60_000,
      // We rely on per-list refetchInterval; focus-refetch on top of
      // that is noise (and breaks the "stable URL → same data" model
      // when the user tabs back to the page).
      refetchOnWindowFocus: false,
    },
  },
  queryCache: new QueryCache({
    onError: (error, query) => {
      const code = trpcCode(error);
      if (code && SILENT_TRPC_CODES.has(code)) return;
      toast.error(error.message, {
        action: {
          label: "retry",
          onClick: query.invalidate,
        },
      });
    },
  }),
});

const trpcClient = createTRPCClient<AppRouter>({
  links: [
    httpBatchLink({
      url: "/trpc",
      fetch(url, options) {
        return fetch(url, {
          ...options,
          credentials: "include",
        });
      },
    }),
  ],
});

export const trpc = createTRPCOptionsProxy<AppRouter>({
  client: trpcClient,
  queryClient,
});
