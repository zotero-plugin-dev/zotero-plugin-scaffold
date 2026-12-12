import type { TestContext } from "./types.js";
import { join, relative } from "node:path";
import process from "node:process";
import { toArray } from "@zotero-plugin/utils";
import { TESTER_DATA_DIR, TESTER_PROFILE_DIR } from "./constant.js";

/**
 * Generates the temporary vitest config that the `zotero-plugin test` CLI
 * delegates to. The config wires the zotero pool (same implementation the
 * user would configure manually — the CLI is a thin wrapper).
 */

export function generateVitestConfig(ctx: TestContext): string {
  const { test } = ctx.config;
  const entries = toArray(test.entries);
  const include = entries.map(entry =>
    `${entry.replace(/[\\/]+$/, "")}/**/*.{spec,test}.?(c|m)[jt]s?(x)`,
  );
  const exclude = toArray(test.exclude ?? []);
  // The legacy test.waitForPlugin flag is passed straight to the pool, which
  // bakes it into the page and polls the expression before the run starts.
  const waitForPlugin = test.waitForPlugin?.trim();
  const waitForPluginOpt = waitForPlugin && waitForPlugin !== "() => true"
    ? `,
      waitForPlugin: ${JSON.stringify(waitForPlugin)}`
    : "";

  // The plugin's built source, as a cwd-relative path for the pool launcher.
  const sep = String.fromCharCode(92);
  const pluginDir = relative(process.cwd(), join(ctx.config.dist, "addon"))
    .split(sep)
    .join("/") || ".";

  // `exclude` replaces vitest's default list instead of extending it, so the
  // generated config spreads the defaults back in before the user's patterns.
  const excludeOpt = exclude.length > 0
    ? `,
    exclude: [...new Set([...configDefaults.exclude, ...${JSON.stringify(exclude)}])]`
    : "";
  const configDefaultsImport = exclude.length > 0
    ? `import { configDefaults } from "vitest/config";
`
    : "";

  const reporter = test.reporter
    ? `,
    reporters: ${JSON.stringify(toArray(test.reporter))}`
    : "";
  const outputFile = test.outputFile
    ? `,
    outputFile: ${JSON.stringify(test.outputFile)}`
    : "";

  return `${configDefaultsImport}import { defineConfig } from "vitest/config";
import { zoteroPool } from "zotero-plugin-scaffold/vitest";

export default defineConfig({
  test: {
    include: ${JSON.stringify(include)}${excludeOpt},
    // One Zotero instance for the whole run: files execute serially and the
    // pool worker is reused (canReuse) instead of booting Zotero per file.
    isolate: false,
    fileParallelism: false,
    // rolldown releases its Rust threads via build.close(); this is a
    // belt-and-suspenders cap so a stale vitest/rolldown behavior cannot
    // hold the CLI open for the default 10s teardown window.
    teardownTimeout: 1000,
    testTimeout: ${test.vitest.timeout},
    hookTimeout: ${test.vitest.timeout},
    bail: ${test.abortOnFail ? 1 : 0}${reporter}${outputFile},
    pool: zoteroPool({
      // The CLI wiped these dirs before this run (see createTester), so the
      // pool must use exactly the same ones — a mismatch would silently reuse
      // stale profiles.
      profileDir: ${JSON.stringify(TESTER_PROFILE_DIR)},
      dataDir: ${JSON.stringify(TESTER_DATA_DIR)},
      pluginDir: ${JSON.stringify(pluginDir)},
      pluginId: ${JSON.stringify(ctx.config.id)},
      extraPrefs: ${JSON.stringify(test.prefs)}${waitForPluginOpt},
    }),
  },
});
`;
}
