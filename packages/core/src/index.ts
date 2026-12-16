export type { Builder, BuildRunOptions } from "./builder/index.js";
export { createBuilder } from "./builder/index.js";
export { replace, replaceInFile } from "./builder/replace.js";
export type { Command, CommandFactory } from "./command.js";
export { baseDefaults, buildDefaults, buildTransform, devServerDefaults } from "./config.js";
export { BASE_DIR, CACHE_DIR, DEFAULT_DIST_TEMP_DIR } from "./constant.js";
export type { DevServer } from "./dev-server.js";
export { createDevServer } from "./dev-server.js";
export type { Manifest } from "./manifest.js";
export type {
  BaseConfig,
  BaseContextFields,
  BaseUserConfig,
  BuildConfig,
  BuilderContext,
  BuildHooks,
  ConfigTransform,
  ContextOf,
  DevServerConfig,
  DevServerContext,
  LintConfig,
  PluginIdentity,
  ResolvedBaseConfig,
  ResolvedBuildConfig,
  ResolvedDevServerConfig,
  ServeHooks,
  TemplateData,
  UserPackageJson,
} from "./types.js";
export type { UpdateJSON } from "./update-json.js";
export { watch } from "./watcher.js";
