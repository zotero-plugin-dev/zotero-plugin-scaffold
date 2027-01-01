import type { Builder } from "./builder/index.js";
import type { Command } from "./command.js";
import type { DevServerContext } from "./types.js";
import { join } from "node:path";
import process from "node:process";
import { ZoteroRunner } from "@zotero-plugin/zotero-runner";
import { createBuilder } from "./builder/index.js";
import { DATA_DIR, PROFILE_DIR } from "./constant.js";
import { watch } from "./watcher.js";

export interface DevServer extends Command {
  run: () => Promise<void>;
  dispose: () => Promise<void>;
}

export async function createDevServer(ctx: DevServerContext): Promise<DevServer> {
  const { logger } = ctx;
  const {
    devtools,
    debugWindow,
    debugLog,
    debugLogDir,
    startArgs,
    prefs,
    createProfileIfMissing,
    asProxy,
    prebuild,
  } = ctx.config.devServer;

  const builder: Builder = await createBuilder(ctx);

  const binaryPath = process.env.ZOTERO_PLUGIN_ZOTERO_BIN_PATH;
  const profilePath = process.env.ZOTERO_PLUGIN_PROFILE_PATH?.trim();
  const dataDir = process.env.ZOTERO_PLUGIN_DATA_DIR?.trim() || (profilePath ? "" : DATA_DIR);

  const runner = new ZoteroRunner({
    binary: {
      path: binaryPath,
      devtools,
      args: [...startArgs],
      debugWindow,
      debugLog,
      debugLogDir,
    },
    profile: {
      path: profilePath || PROFILE_DIR,
      dataDir,
      createIfMissing: createProfileIfMissing,
      customPrefs: prefs,
    },
    plugins: {
      list: [
        {
          id: ctx.config.id,
          sourceDir: join(ctx.config.dist, "addon"),
        },
      ],
      asProxy,
    },
  });

  const { channel, version } = runner.binaryInfo;
  const label = `Using Zotero ${version ?? "unknown version"} (${channel ?? "unknown channel"}).`;
  logger.info(channel === "beta"
    ? label
    : `${label} The beta channel is recommended for plugin development.`);

  let watcher: ReturnType<typeof watch> | undefined;
  let disposing: Promise<void> | undefined;
  let settleRun!: () => void;
  const settled = new Promise<void>((resolve) => {
    settleRun = resolve;
  });

  function dispose(): Promise<void> {
    if (disposing)
      return disposing;

    disposing = (async () => {
      try {
        const results = await Promise.allSettled([
          runner.close(),
          watcher?.close(),
          builder.dispose(),
        ]);
        const errors = results
          .filter((result): result is PromiseRejectedResult => result.status === "rejected")
          .map(result => result.reason);
        if (errors.length > 0) {
          process.exitCode = 1;
          for (const error of errors)
            logger.error(error);
          throw errors[0];
        }
      }
      finally {
        watcher = undefined;
        settleRun();
      }
    })();

    return disposing;
  }

  async function reload(): Promise<void> {
    logger.tip("Reloading...");
    await runner.reloadAllPlugins();
    await ctx.hooks.callHook("serve:onReloaded", ctx);
  }

  async function run(): Promise<void> {
    await ctx.hooks.callHook("serve:init", ctx);

    if (prebuild) {
      await builder.run({ pack: false });
      await ctx.hooks.callHook("serve:prebuild", ctx);
    }

    if (disposing)
      return disposing;

    await runner.run();

    if (disposing)
      return disposing;

    void runner.waitForExit().then(
      () => {
        logger.info("Zotero terminated.");
        void dispose().catch(() => {});
      },
      (error) => {
        process.exitCode = 1;
        logger.error(error);
        void dispose().catch(() => {});
      },
    );

    watcher = watch(
      [...ctx.config.source],
      [...ctx.config.watchIgnore],
      {
        onReady: async () => {
          await ctx.hooks.callHook("serve:ready", ctx);
          logger.clear();
          logger.ready("Server Ready!");
        },
        onChange: async (path) => {
          await ctx.hooks.callHook("serve:onChanged", ctx, path);
          await builder.rebuild(path);
          await reload();
        },
      },
    );

    await settled;
  }

  return { run, dispose };
}
