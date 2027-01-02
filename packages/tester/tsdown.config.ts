import { copyFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "tsdown";
import Raw from "unplugin-raw/rolldown";

const require = createRequire(import.meta.url);

export default defineConfig({
  entry: [
    "./src/index.ts",
    // Lightweight config parts for the configuration loader (`./config`)
    "./src/config.ts",
    // Public facade, re-exported by scaffold as `zotero-plugin-scaffold/test`
    "./src/api/index.ts",
    // Target of the esbuild onResolve redirect (internal, see `exports`)
    "./src/shim/index.ts",
    // Test runtime template, bundled per run by `buildTestRuntime()`
    "./src/test-runtime-setup.ts",
  ],
  plugins: [
    Raw(),
  ],
  deps: {
    // `dependencies` stay external in the published dist: the test libraries
    // must never be inlined into the tester bundle.
    neverBundle: [
      /^chai(\/|$)/,
      /^@vitest\/expect(\/|$)/,
      /^@vitest\/spy(\/|$)/,
      /^@sinonjs\/fake-timers(\/|$)/,
    ],
  },
  async onSuccess() {
    // Vendor the official browser build of mocha verbatim: the test page loads
    // it as a separate script, so its stack traces map 1:1 to upstream.
    const source = require.resolve("mocha/mocha.js");
    const target = fileURLToPath(new URL("./dist/vendor/mocha.js", import.meta.url));
    await mkdir(dirname(target), { recursive: true });
    await copyFile(source, target);
  },
});
