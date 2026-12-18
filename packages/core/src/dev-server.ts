import type { Builder } from "./builder/index.js";
import type { Command } from "./command.js";
import type { DevServerContext } from "./types.js";
import { join } from "node:path";
import process from "node:process";
import { ZoteroRunner } from "@zotero-plugin/zotero-runner";
import { createBuilder } from "./builder/index.js";
import { watch } from "./watcher.js";

export interface DevServer extends Command {
  run: () => Promise<void>;
  dispose: () => Promise<void>;
}

export async function createDevServer(ctx: DevServerContext): Promise<DevServer> {
  const { logger } = ctx;
  const {
    devtools,
    debugOutputWindow,
    debugOutputFile,
    startArgs,
    prefs,
    createProfileIfMissing,
    asProxy,
    prebuild,
  } = ctx.config.devServer;

  const builder: Builder = await createBuilder(ctx);

  const runner = new ZoteroRunner({
    binary: {
      devtools,
      args: [...startArgs],
      debugOutputWindow,
      debugOutputFile,
    },
    profile: {
      path: process.env.ZOTERO_PLUGIN_PROFILE_PATH,
      dataDir: process.env.ZOTERO_PLUGIN_DATA_DIR,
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

  async function dispose(): Promise<void> {
    disposing ??= (async () => {
      await watcher?.close();
      watcher = undefined;

      runner.exit();

      await builder.dispose();
      settleRun();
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

    await runner.run();

    const onZoteroExit = (): void => {
      logger.info("Zotero terminated.");
      void dispose();
    };
    runner.process?.on("exit", onZoteroExit);
    runner.process?.on("close", onZoteroExit);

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
