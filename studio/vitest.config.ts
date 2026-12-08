import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

const src = (name: string) => fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      // Before the package itself: an alias matches as a prefix.
      "@amo-studio/protocol/matters": fileURLToPath(new URL("./packages/protocol/src/matters.ts", import.meta.url)),
      "@amo-studio/protocol": src("protocol"),
      "@amo-studio/testkit": src("testkit"),
      "@amo-studio/account": src("account"),
      // Before the package itself: an alias matches as a prefix.
      "@amo-studio/locate/download": fileURLToPath(new URL("./packages/locate/src/download.ts", import.meta.url)),
      "@amo-studio/locate/processes": fileURLToPath(new URL("./packages/locate/src/processes.ts", import.meta.url)),
      "@amo-studio/locate/studio-host": fileURLToPath(new URL("./packages/locate/src/studio-host.ts", import.meta.url)),
      "@amo-studio/locate": src("locate"),
      "@amo-studio/traymenu": src("traymenu"),
      "@amo-studio/host": src("host"),
      "@amo-studio/reviewer": src("reviewer"),
      // Before the package itself: an alias matches as a prefix.
      "@amo-studio/relay/light": fileURLToPath(new URL("./packages/relay/src/light.ts", import.meta.url)),
      "@amo-studio/relay": src("relay"),
    },
  },
  test: {
    // scripts/: the release scripts' testable parts (platform-publish.mjs).
    include: ["packages/*/src/**/*.test.ts", "scripts/**/*.test.mjs"],
    // A node:test smoke against a running android-fixture.mjs (node --test), not a vitest suite: vitest finds none in it and fails the run.
    exclude: [...configDefaults.exclude, "scripts/android-fixture.test.mjs"],
  },
});
