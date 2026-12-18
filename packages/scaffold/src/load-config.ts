import type { ConfigTransform, ResolvedBaseConfig, TemplateData, UserPackageJson } from "@zotero-plugin/core";
import type { Context, UserConfig } from "./types.js";
import { dateFormat, logger, parseRepoUrl, template, toArray } from "@zotero-plugin/utils";
import { loadConfig as c12 } from "c12";
import { deepFreeze, isPlainObject, kebabCase } from "es-toolkit";
import { readJsonSync } from "fs-extra/esm";
import { createHooks } from "hookable";
import { defaults, transforms } from "./config.js";

/**
 * Loads the user configuration, resolves all defaults and slice-specific
 * transformations, and assembles the command context.
 *
 * The returned `ctx.config` is frozen: it is an input from here on.
 *
 * @param overrides Highest priority configuration, e.g. CLI arguments.
 * @returns Context with user-defined and default configuration merged and resolved.
 */
export async function loadConfig(overrides?: UserConfig): Promise<Context> {
  const result = await c12<UserConfig>({
    name: "zotero-plugin",
    dotenv: true,
    packageJson: true,

    defaults,
    overrides: overrides as UserConfig | undefined,
  });

  const config = result.config as unknown as ResolvedBaseConfig & Record<string, any>;

  if (config.logLevel)
    logger.setLogLevel(config.logLevel);

  // Load user's package.json
  const pkgUser = readJsonSync("package.json", {
    encoding: "utf-8",
  }) as UserPackageJson;
  const { name, version } = pkgUser;
  const repoUrl = typeof pkgUser.repository === "string"
    ? pkgUser.repository
    : pkgUser.repository?.url;
  const { owner, repo } = parseRepoUrl(repoUrl);

  // Parsing dynamic default values
  config.name ||= name;
  config.id ||= config.name;
  config.namespace ||= config.name;
  config.xpiName ||= kebabCase(config.name);

  // Parse template strings in config
  const isPreRelease = version.includes("-");
  const templateData: TemplateData = {
    owner,
    repo,
    version,
    isPreRelease,
    updateJson: isPreRelease ? "update-beta.json" : "update.json",
    xpiName: config.xpiName,
    buildTime: dateFormat("YYYY-mm-dd HH:MM:SS", new Date()),
  };
  config.updateURL = template(config.updateURL, templateData);
  config.xpiDownloadLink = template(config.xpiDownloadLink, templateData);

  // Let each command package patch its own configuration
  for (const transform of transforms as ConfigTransform[]) {
    const patch = transform(config, templateData, pkgUser);
    if (patch)
      Object.assign(config, patch);
  }

  config.source = toArray<string>(config.source);
  config.watchIgnore = [
    ...toArray<string | RegExp>(config.watchIgnore),
  ];

  // Convention: every top-level module config keeps its hook registry under
  // `hooks`, e.g. `build.hooks`, `devServer.hooks`, `test.hooks` and
  // `release.hooks`. Discovering them by shape keeps transforms free of any
  // hooks bookkeeping.
  const hooks = createHooks<any>();
  for (const value of Object.values(config)) {
    if (!isPlainObject(value) || !isPlainObject(value.hooks))
      continue;
    hooks.addHooks(value.hooks);
  }

  // Freeze last: the c12 merge, the template interpolation and every transform
  // still write to the configuration.
  deepFreeze(config);

  return {
    config,
    pkgUser,
    version,
    hooks,
    logger,
    templateData,
  } as unknown as Context;
}
