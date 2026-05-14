import { protectedProcedure, publicProcedure, router } from "../index";
import { appInstancesRouter } from "./app-instances";
import { appTemplatesRouter } from "./app-templates";
import { environmentsRouter } from "./environments";
import { todoRouter } from "./todo";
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
  todo: todoRouter,
  environment: environmentsRouter,
  appTemplate: appTemplatesRouter,
  appInstance: appInstancesRouter,
  workspace: workspacesRouter,
});
export type AppRouter = typeof appRouter;
