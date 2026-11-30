import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      { test: { name: "unit", include: ["test/unit/**/*.test.ts", "src/**/*.test.ts"] } },
      {
        // README examples import the package by name; resolve it to the source.
        resolve: {
          alias: {
            "@razman/nodedb-ts-client": fileURLToPath(new URL("src/index.ts", import.meta.url)),
          },
        },
        test: {
          name: "integration",
          include: ["test/integration/**/*.test.ts"],
          globalSetup: ["test/integration/global-setup.ts"],
          // Several tests make dozens of sequential round trips to the Server (one per hostile
          // string). On a loaded machine those can pass 30 s, which fails the test without any
          // bug. 120 s still catches a real hang.
          testTimeout: 120_000,
          hookTimeout: 120_000,
        },
      },
    ],
  },
});
