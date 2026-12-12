/**
 * `zotero-plugin test` — thin wrapper around vitest.
 *
 * The heavy lifting (bundling, Zotero lifecycle, message bridge, test
 * execution) lives in the zotero pool (`zoteroPool` from
 * `@zotero-plugin/tester/vitest`). This command only:
 *   1. builds the user's plugin (prebuild)
 *   2. generates a temporary vitest config that wires the pool
 *   3. spawns vitest and forwards its exit code
 */
import type { Command } from "@zotero-plugin/config";
import type { Builder } from "@zotero-plugin/core";
import type { TestContext } from "./types.js";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { createBuilder } from "@zotero-plugin/core";
import { logger, toArray } from "@zotero-plugin/utils";
import { emptyDir, outputFile } from "fs-extra/esm";
import { isAgent, isCI } from "std-env";
import { generateVitestConfig } from "./cli-config.js";
import { TESTER_DATA_DIR, TESTER_PROFILE_DIR } from "./constant.js";
import { prepareHeadless } from "./headless.js";

export interface Tester extends Command {
  run: () => Promise<void>;
  dispose: () => Promise<void>;
}

export async function createTester(ctx: TestContext): Promise<Tester> {
  const builder: Builder = await createBuilder(ctx);

  // The resolved config is deeply read-only, and the CI/agent overrides only
  // affect this run, so they are kept as local flags instead of being written
  // back into the config.
  const headless = ctx.config.test.headless || isCI;
  const watch = ctx.config.test.watch && !isCI && !isAgent;

  let disposing: Promise<void> | undefined;

  async function dispose(): Promise<void> {
    disposing ??= (async () => {
      await builder.dispose();
    })();

    return disposing;
  }

  async function run(): Promise<void> {
    process.env.NODE_ENV ??= "test";

    // Stale profiles are cleaned so every run starts from a fresh Zotero.
    await emptyDir(TESTER_PROFILE_DIR);
    await emptyDir(TESTER_DATA_DIR);
    await ctx.hooks.callHook("test:init", ctx);

    // Prebuild the user's plugin (the pool loads it as a proxy addon).
    await builder.run({ pack: false });
    await ctx.hooks.callHook("test:prebuild", ctx);

    if (headless)
      await prepareHeadless();

    // Generate the temporary vitest config that wires the zotero pool. The
    // legacy test.waitForPlugin expression is passed to the pool, which bakes
    // it into the page and polls it before the run starts.
    const configPath = join(process.cwd(), ".scaffold", "vitest.config.ts");
    await outputFile(configPath, generateVitestConfig(ctx));
    logger.debug(`Generated vitest config at ${configPath}`);

    // The pool bundles the test files right after vitest starts (inside the
    // child process); this hook is the CLI-level "about to bundle" point.
    await ctx.hooks.callHook("test:bundleTests", ctx);

    // Delegate to the project's vitest; the pool owns the Zotero lifecycle.
    const vitestCli = resolveVitestCli();
    if (!vitestCli) {
      logger.error(
        "vitest not found. Install it in your project with "
        + "`npm install -D vitest@^5` (the zotero pool runs on vitest).",
      );
      process.exit(1);
    }

    const args = watch
      ? []
      : ["run"];
    // Positional filters narrow the run down to files whose path contains any
    // of them, like `vitest run [...filters]`.
    args.push(...toArray(ctx.config.test.filter ?? []));
    args.push("--config", configPath);

    // Tests are about to run: the pool boots Zotero and executes the files
    // inside the vitest child process. (spawnSync blocks the event loop, so
    // any async work a test:run hook starts must complete before vitest
    // spawns.)
    await ctx.hooks.callHook("test:run", ctx);

    const result = spawnSync(process.execPath, [vitestCli, ...args], {
      stdio: "inherit",
    });

    await ctx.hooks.callHook("test:exit", ctx);
    process.exit(result.status ?? 1);
  }

  return { run, dispose };
}

/**
 * The CLI entry of the project's vitest installation.
 *
 * Resolution goes through Node so that a workspace install, a hoisted
 * `node_modules` and pnpm's symlinked store all work: the project's own copy
 * wins, and Scaffold's copy is the fallback (it is a dev dependency here, and
 * a peer dependency for users).
 */
function resolveVitestCli(): string | undefined {
  const bases = [
    // the project being tested first, so its pinned vitest version wins
    join(process.cwd(), "noop.js"),
    // then whatever vitest Scaffold itself can see
    fileURLToPath(new URL("noop.js", import.meta.url)),
  ];

  for (const base of bases) {
    try {
      const pkgPath = createRequire(base).resolve("vitest/package.json");
      const { bin } = JSON.parse(readFileSync(pkgPath, "utf-8")) as {
        bin?: string | Record<string, string>;
      };
      const entry = typeof bin === "string"
        ? bin
        : bin?.vitest;
      if (entry)
        return join(dirname(pkgPath), entry);
    }
    catch {
      // Not resolvable from this base: try the next one.
    }
  }

  return undefined;
}

export { testDefaults, testTransform } from "./config.js";
export { TESTER_DATA_DIR, TESTER_PLUGIN_ID, TESTER_PROFILE_DIR } from "./constant.js";
export { prepareHeadless } from "./headless.js";
export type {
  ResolvedTestConfig,
  TestConfig,
  TestContext,
  TestHooks,
} from "./types.js";
