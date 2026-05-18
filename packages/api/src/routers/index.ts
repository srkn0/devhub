import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";

import { protectedProcedure, publicProcedure, router } from "../index";
import { adminRouter } from "./admin";
import { appInstancesRouter } from "./app-instances";
import { appTemplatesRouter } from "./app-templates";
import { auditRouter } from "./audit";
import { environmentsRouter } from "./environments";
import { workspacesRouter } from "./workspaces";

export const appRouter = router({
  healthCheck: publicProcedure.query(() => {
    return "OK";
  }),
  privateData: protectedProcedure.query(({ ctx }) => {
    return {
      message: "This is private",
      user: ctx.session.user,
    };
  }),
  environment: environmentsRouter,
  appTemplate: appTemplatesRouter,
  appInstance: appInstancesRouter,
  workspace: workspacesRouter,
  audit: auditRouter,
  admin: adminRouter,
});
export type AppRouter = typeof appRouter;

// Convenience aliases so call sites can derive client types without
// re-importing inferRouter*. Use as: RouterOutputs["audit"]["list"].
export type RouterOutputs = inferRouterOutputs<AppRouter>;
export type RouterInputs = inferRouterInputs<AppRouter>;
