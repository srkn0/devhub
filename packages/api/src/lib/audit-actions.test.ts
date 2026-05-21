import { describe, expect, it } from "vitest";

import { AUDIT_ACTIONS, AUDIT_PREFIX } from "./audit-actions";

describe("audit-actions", () => {
  it("every resource-scoped action starts with its AUDIT_PREFIX", () => {
    // The structural guarantee that makes the admin audit-slice bug (reader
    // prefix drifting from writer actions) impossible: a per-resource audit
    // query filters on AUDIT_PREFIX.<x>, so every <x>.* action must match it.
    const groups: Array<[string, string[]]> = [
      [
        AUDIT_PREFIX.instance,
        [
          AUDIT_ACTIONS.instanceCreate,
          AUDIT_ACTIONS.instanceUpdate,
          AUDIT_ACTIONS.instanceDelete,
          AUDIT_ACTIONS.instanceRestart,
          AUDIT_ACTIONS.instanceCredentialsRead,
          AUDIT_ACTIONS.instanceLogsRead,
        ],
      ],
      [
        AUDIT_PREFIX.workspace,
        [
          AUDIT_ACTIONS.workspaceCreate,
          AUDIT_ACTIONS.workspaceUpdate,
          AUDIT_ACTIONS.workspaceDelete,
          AUDIT_ACTIONS.workspaceRestart,
        ],
      ],
      [
        AUDIT_PREFIX.template,
        [
          AUDIT_ACTIONS.templateCreate,
          AUDIT_ACTIONS.templateUpdate,
          AUDIT_ACTIONS.templateDelete,
        ],
      ],
      [
        AUDIT_PREFIX.env,
        [
          AUDIT_ACTIONS.envCreate,
          AUDIT_ACTIONS.envDelete,
          AUDIT_ACTIONS.envMemberAdd,
          AUDIT_ACTIONS.envMemberRemove,
          AUDIT_ACTIONS.envMemberLeave,
        ],
      ],
    ];
    for (const [prefix, actions] of groups) {
      for (const action of actions) {
        expect(action.startsWith(prefix)).toBe(true);
      }
    }
  });

  it("action values are unique", () => {
    const values = Object.values(AUDIT_ACTIONS);
    expect(new Set(values).size).toBe(values.length);
  });
});
