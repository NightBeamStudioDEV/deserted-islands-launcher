import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    testTimeout: 30_000,
    pool: "forks",
  },
  define: {
    __NB_RELEASE_KEYS__: JSON.stringify({ keys: {}, revoked: [] }),
    __NB_MS_CLIENT_ID__: JSON.stringify(""),
    __NB_APP_VERSION__: JSON.stringify("2.0.0"),
  },
});
