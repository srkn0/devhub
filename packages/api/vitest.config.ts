import { defineConfig } from "vitest/config";

// Stub env at config-load so @devhub/env's createEnv() (executed at
// module-import time inside @devhub/db etc.) doesn't reject a missing
// DATABASE_URL / BETTER_AUTH_SECRET / BETTER_AUTH_URL when the test file
// imports a router-side helper that pulls those in transitively.
process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
process.env.BETTER_AUTH_SECRET ??= "test-secret-for-tests-only-min-32-chars-xxxxxxx";
process.env.BETTER_AUTH_URL ??= "http://localhost:3000";

export default defineConfig({
  test: {
    // Look for tests next to the code (lib/foo.test.ts), not in a separate
    // dir — keeps the test discoverable from the file you're editing.
    include: ["src/**/*.test.ts"],
    environment: "node",
    isolate: true,
  },
});
