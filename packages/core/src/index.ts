export type { Builder, BuildRunOptions } from "./builder/index.js";
export { createBuilder } from "./builder/index.js";
export { replace, replaceInFile } from "./builder/replace.js";
export type { Command, CommandFactory } from "./command.js";
export { baseDefaults, buildDefaults, buildTransform, devServerDefaults } from "./config.js";
export { BASE_DIR, CACHE_DIR, DEFAULT_DIST_TEMP_DIR } from "./constant.js";
export type { BaseContextFields, ContextOf } from "./context.js";
export type { DevServer } from "./dev-server.js";
export { createDevServer } from "./dev-server.js";
export type {
  BaseConfig,
  BaseUserConfig,
  BuildConfig,
  BuilderContext,
  BuildHooks,
  ConfigTransform,
  DevServerConfig,
  DevServerContext,
  LintConfig,
  Manifest,
  PluginIdentity,
  ResolvedBaseConfig,
  ResolvedBuildConfig,
  ResolvedDevServerConfig,
  ServeHooks,
  TemplateData,
  UpdateJSON,
  UserPackageJson,
} from "./types.js";
export { watch } from "./watcher.js";
