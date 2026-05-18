import { router } from "../../index";

import { environmentsRouter } from "./environments";
import { instancesRouter } from "./instances";
import { overviewRouter } from "./overview";
import { usersRouter } from "./users";
import { workspacesRouter } from "./workspaces";

// Composes the five admin sub-routers into one router exposed at
// `admin.*` on the tRPC API. Each sub-router lives in its own file so the
// previous 815-line admin.ts (five concerns mashed together) is no longer
// the entry point for any single edit.
export const adminRouter = router({
  overview: overviewRouter,
  users: usersRouter,
  environments: environmentsRouter,
  instances: instancesRouter,
  workspaces: workspacesRouter,
});
