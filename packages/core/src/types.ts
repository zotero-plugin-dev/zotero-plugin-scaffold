import type { DeepPartial, DeepReadonly, Logger, LogLevelType, Merge } from "@zotero-plugin/utils";
import type { BuildOptions } from "esbuild";
import type { Hookable } from "hookable";

export interface Manifest {
  [key: string]: any;
  manifest_version: number;
  name: string;
  version: string;
  description?: string;
  homepage_url?: string;
  author?: string;
  icons?: Record<string, string>;
  applications: {
    zotero: {
      id: string;
      update_url: string;
      strict_min_version?: string;
      strict_max_version?: string;
    };
  };
}

/**
 * Update json
 * @see https://extensionworkshop.com/documentation/manage/updating-your-extension/
 */
export interface UpdateJSON {
  addons: {
    [addonID: string]: {
      updates: Array<{
        version: string;
        update_link?: string;
        /**
         * A cryptographic hash of the file pointed to by `update_link`.
         * This must be provided if `update_link` is not a secure URL.
         * If present, this must be a string beginning with either `sha256:` or `sha512:`,
         * followed by the hexadecimal-encoded hash of the matching type.
         */
        update_hash?: string;
        applications: {
          zotero: {
            strict_min_version?: string;
            strict_max_version?: string;
          };
          [application: string]: {
            strict_min_version?: string;
            strict_max_version?: string;
          };
        };
      }>;
    };
  };
}

/**
 * Placeholder type for the not-yet-implemented lint command.
 *
 * It is defined in the core package instead of `@zotero-plugin/linter`
 * because the published d.ts files must not reference a private package.
 */
export interface LintConfig {}

/**
 * The minimal shape of the user's package.json used by scaffold.
 */
export interface UserPackageJson {
  name: string;
  version: string;
  repository?: string | {
    url?: string;
  };
  config?: {
    /**
     * @deprecated Use `build.prefs.prefix` instead.
     */
    prefsPrefix?: string;
  };
}

/**
 * The identity fields of a plugin.
 */
export interface PluginIdentity {
  /**
   * The name of plugin.
   *
   * 插件名。
   *
   * @default package-json.name
   */
  name: string;
  /**
   * The ID of plugin.
   *
   * Usually in the form of an email address or UUID.
   *
   * 插件 ID。
   *
   * 通常是邮箱地址或 UUID 的形式。
   *
   * @default package-json.name
   */
  id: string;
  /**
   * Namespace of plugin.
   *
   * This attribute is also used to prevent plugin conflicts,
   * it may be used for plugin HTML element ids, preference prefixes,
   * fluent filename prefixes, fluent message prefixes, etc.
   *
   * Unlike the plugin id, this value should be HTML ID and Fluent Message
   * compliant, i.e. contain at least one character and only letters and dashes.
   *
   * 插件命名空间。
   *
   * 这个属性也用于防止插件冲突，它可能被用于插件的 HTML 元素 id，
   * 首选项前缀，Fluent 文件名前缀、Fluent message 前缀等。
   *
   * 与插件 ID 不同的是，这个值应是符合 HTML ID 和 Fluent Message 规范的，
   * 即：至少包含一个字符，仅包含字母和短横线。
   *
   * @default kebabCase(name)
   */
  namespace: string;
  /**
   * XPI filename.
   *
   * XPI 文件名。
   *
   * @default kebabCase(name)
   */
  xpiName: string;
}

/**
 * The resolved base configuration, i.e. all top-level keys that do not belong
 * to a command-specific slice.
 */
export interface BaseConfig extends PluginIdentity {
  /**
   * Source root directory or directories for the plugin.
   *
   * These paths are:
   * - Watched during development to trigger rebuilds on changes.
   * - Used to remove the top-level asset directory (e.g. `assets/`) during build,
   *   so that only its contents are copied directly to the output root.
   *
   * 插件的源码根目录（可为字符串或字符串数组）。
   *
   * 用于以下两个目的：
   * - 在开发模式下监听这些目录，以便在文件变更时触发重建；
   * - 在构建阶段中，用于识别 assets 所在的顶层目录，以移除该目录本身，仅将其内容复制到输出目录的根部。
   *
   * @example ["src", "addon"]
   *
   * @default "src"
   */
  source: string | string[];

  /**
   * The files to ignore when watching.
   *
   * 忽略的监听文件。
   *
   * @default []
   */
  watchIgnore: string | RegExp | (string | RegExp)[];

  /**
   * The build directories.
   *
   * Scaffold will store the code before packaging after the build at `${dist}/addon`.
   * Store the packaging results at `${dist}/${xpiName}.xpi`.
   *
   * 构建目录。
   *
   * 脚手架将在 `${dist}/addon` 存放构建后打包前的代码。
   * 在 `${dist}/${xpiName}.xpi` 存放打包结果。
   *
   * @default ".scaffold/build"
   */
  dist: string;

  /**
   * The download link of XPI.
   *
   * Some placeholders are available, see {@link TemplateData}.
   *
   * XPI 文件的地址。
   *
   * 一些可用的占位符请参阅 {@link TemplateData}。
   *
   * @default `https://github.com/{{owner}}/{{repo}}/releases/download/v{{version}}/{{xpiName}}.xpi`
   */
  xpiDownloadLink: string;

  /**
   * The uri of update.json.
   *
   * Some placeholders are available, see {@link TemplateData}.
   *
   * update.json 文件的地址。
   *
   * 一些可用的占位符请参阅 {@link TemplateData}。
   *
   * @default `https://github.com/{{owner}}/{{repo}}/releases/download/release/{{updateJson}}`
   */
  updateURL: string;

  /**
   * Level of the log.
   *
   * 日志等级。
   *
   * @default "INFO"
   */
  logLevel: LogLevelType;

  /**
   * Configurations of the (not-yet-implemented) lint command.
   *
   * （尚未实现的）lint 命令的配置。
   */
  lint: LintConfig;
}

/**
 * User-facing base configuration. All fields are deeply optional, matching the
 * historic `UserConfig extends RecursivePartial<Config>` shape.
 */
export type BaseUserConfig = DeepPartial<BaseConfig>;

export type ResolvedBaseConfig = Merge<BaseConfig, {
  source: string[];
  watchIgnore: (string | RegExp)[];
}>;

export interface TemplateData {
  /**
   * `owner` and `repo` will be extracted from the `repository` property in `package.json`.
   */
  owner: string;
  repo: string;
  version: string;
  isPreRelease: boolean;
  updateJson: string;
  xpiName: string;
  buildTime: string;
}

/**
 * A transformation applied to the resolved configuration by a command package.
 *
 * Each command package contributes one transform that resolves its own slice and
 * returns a patch for the engine to merge, so it never mutates its input. `TPatch`
 * is that patch's shape: declaring it as the resolved slice turns a missing
 * normalization into a compile error.
 *
 * Hooks are discovered by convention instead of being declared here: after all
 * transforms are applied, the engine scans top-level config objects and
 * registers their `hooks` field, e.g. `build.hooks` or `devServer.hooks`.
 */
export type ConfigTransform<
  TConfig extends object = any,
  TPatch extends Partial<TConfig> = Partial<TConfig>,
> = (
  config: BaseConfig & TConfig,
  templateData: TemplateData,
  pkgUser: UserPackageJson,
) => TPatch | void;

export interface BaseContextFields {
  pkgUser: UserPackageJson;
  version: string;
  templateData: TemplateData;
  logger: Logger;

  hooks: Hookable<any>;
}

/** A slice that contributes nothing, so that the default is a no-op. */
type NoSlice = Record<never, never>;

/**
 * Builds a command context from its resolved configuration slice and the
 * runtime fields it flattens onto the context, next to `version`.
 */
export type ContextOf<
  TResolvedConfig extends object = NoSlice,
  TRuntime extends object = NoSlice,
> = BaseContextFields & {
  config: DeepReadonly<ResolvedBaseConfig & TResolvedConfig>;
} & TRuntime;

export interface DefineConfig {
  [key: string]: string;
}

export interface FluentConfig {
  /**
   * Add plugin namespace prefixes to all FTL files to avoid conflicts.
   *
   * The default prefix is `${namespace}-`.
   *
   * 为所有 FTL 文件添加插件前缀以避免冲突。
   *
   * 默认前缀为 `${namespace}-`。
   *
   * @default true
   */
  prefixLocaleFiles: boolean;
  /**
   * Add plugin namespace prefixes to all FTL messages to avoid conflicts.
   *
   * The default prefix is `${namespace}-`.
   *
   * 为所有 FTL message 添加插件前缀以避免冲突。
   *
   * 默认前缀为 `${namespace}-`。
   *
   * @default true
   */
  prefixFluentMessages: boolean;
  /**
   * Messages to ignore.
   *
   * 需要忽略的 Fluent Messages。
   *
   * @default []
   */
  ignore: string[];
  /**
   * Generate i10n.d.ts form fluent messages.
   *
   * - false: disable
   * - string: path of dts file
   *
   * 为 Fluent messages 生成类型声明文件。
   *
   * - false: 禁用
   * - string：dts 文件路径
   *
   * @default 'typings/i10n.d.ts'
   */
  dts: string | false;
}

export interface PrefsConfig {
  /**
   * Prefixes the keys of preferences in `prefs.js` and
   * the value of the `preference` attribute in XHTML files.
   *
   * 为 `prefs.js` 中的首选项键和 XHTML 文件中的 `preference` 属性的值
   * 添加前缀。
   *
   * @default true
   */
  prefixPrefKeys: boolean;
  /**
   * Prefixes for Preference Keys, no dot at the end.
   *
   * 首选项键的前缀，结尾不需要加点号。
   *
   * @default 'extensions.${namespace}'
   */
  prefix: string;
  /**
   * Generate prefs.d.ts form prefs.js.
   *
   * - false: disable
   * - string: path of dts file
   *
   * 为首选项生成类型声明文件。
   *
   * - false: 禁用
   * - string：dts 文件路径
   *
   * @default 'typings/prefs.d.ts'
   */
  dts: false | string;
}

export interface MakeManifestConfig {
  /**
   * Whether to manage manifest.json automatically.
   *
   * If false, the developer is expected to provide `manifest.json` themselves.
   *
   * 是否自动管理 `manifest.json`。
   *
   * 如果此项为 false，则开发者应自行准备 `manifest.json`。
   *
   * @default true
   */
  enable: boolean;
  /**
   * Template of manifest.
   *
   * manifest 模板。
   *
   * @deprecated
   */
  template?: Manifest;
}

export interface MakeUpdateJsonConfig {
  /**
   * Historical update data.
   *
   * This can be useful if you need to distribute different plugin versions
   * for different versions of Zotero.
   *
   * 已有的更新数据。
   *
   * 如果你需要为不同版本的 Zotero 分发不同的插件版本，这可能会很有用。
   *
   * @see {@link https://www.zotero.org/support/dev/zotero_7_for_developers#updaterdf_updatesjson | Zotero 7 for developers}
   * @see {@link https://extensionworkshop.com/documentation/manage/updating-your-extension/ | Updating your extension}
   * @see {@link https://zotero-chinese.com/plugin-dev-guide/reference/update | 更新清单 (In chinese)}
   *
   * @default []
   */
  updates: UpdateJSON["addons"][string]["updates"];
  /**
   * Whether or not to write the hash of the xpi file to update.json.
   *
   * 是否向 `update.json` 中写入 xpi 文件的 hash。
   *
   * @default true
   */
  hash: boolean;
}

export interface BuildConfig {
  build: {
    /**
     * The static assets.
     *
     * - Typically includes icons, ftl files, 3rd party JavaScript files, CSS files, XHTML files, etc.
     * - is an array of `glob` modes and supports negation modes.
     * - Do not add an entire directory unless it has no files to exclude.
     *
     * 静态资源文件。
     *
     * - 通常包括图标、ftl 文件、第三方 JavaScript 文件、CSS 文件、XHTML 文件等。
     * - 是一个 `glob` 模式数组，支持否定模式。
     * - 除非一个目录没有需要排除的文件，否则不要添加整个目录。
     *
     * @see {@link https://github.com/sindresorhus/globby?tab=readme-ov-file#globbing-patterns | Pattern syntax | 语法说明 }
     *
     * @example `["src/**\/*.*", "!src/**\/*.ts"]` (no `\`)
     *
     * @default "addon/**\/*.*" (no `\`)
     */
    assets: string | string[];
    /**
     * The placeholders to replace in static assets.
     *
     * - At build time, scaffolding uses the key of the placeholder to build the regular pattern `/__${key}__/g` and replaces matches with `value`.
     * - Replacement happens for all files under `assets`.
     *
     * 静态资源文本占位符。
     *
     * - 在构建时，脚手架使用占位符的 key 建立正则模式 `/__${key}__/g`，并将匹配到的内容替换为 `value`。
     * - 替换发生在 `assets` 下的所有文件。
     */
    define: DefineConfig;
    fluent: FluentConfig;
    prefs: PrefsConfig;
    /**
     * Configurations of esbuild.
     *
     * Paths should be relative to the root directory of the project.
     * And if `outfile` and `outdir` not start with `dist`,
     * `dist/` will be automatically added as a prefix.
     *
     * esbuild 配置。
     *
     * 路径应相对于项目根目录。
     * 其中 `outfile` 和 `outdir` 若不以 `dist` 开头，
     * 则会自动添加 `dist/` 前缀。
     *
     * @default []
     */
    esbuildOptions: BuildOptions[];
    /**
     * Make manifest.json.
     *
     * 生成 `manifest.json`。
     */
    makeManifest: MakeManifestConfig;
    /**
     * Make update manifest.
     *
     * 生成 `update.json`。
     */
    makeUpdateJson: MakeUpdateJsonConfig;
    /**
     * The lifecycle hooks.
     *
     * 生命周期钩子。
     */
    hooks: Partial<BuildHooks>;
  };
}

export type ResolvedBuildConfig = Merge<BuildConfig, {
  build: { assets: string[] };
}>;

export interface BuildHooks {
  "build:init": (ctx: BuilderContext) => void | Promise<void>;
  "build:mkdir": (ctx: BuilderContext) => void | Promise<void>;
  "build:copyAssets": (ctx: BuilderContext) => void | Promise<void>;
  "build:makeManifest": (ctx: BuilderContext) => void | Promise<void>;
  "build:fluent": (ctx: BuilderContext) => void | Promise<void>;
  "build:bundle": (ctx: BuilderContext) => void | Promise<void>;
  "build:pack": (ctx: BuilderContext) => void | Promise<void>;
  "build:makeUpdateJSON": (ctx: BuilderContext) => void | Promise<void>;
  "build:done": (ctx: BuilderContext) => void | Promise<void>;
}

export interface DevServerConfig {
  devServer: {
    /**
     * Open devtool on Zotero start.
     *
     * 在 Zotero 启动时打开 devtool。
     *
     * @default true
     */
    devtools: boolean;
    /**
     * Additional command line arguments when starting Zotero.
     *
     * 启动 Zotero 时附加的命令行参数。
     *
     * @default []
     */
    startArgs: string[];

    /**
     * Whether to open the Zotero Debug Output window on startup
     * (appends `-ZoteroDebug`).
     *
     * This only controls the window. Debug output is recorded to log files
     * when `debugLog` is enabled: scaffold then appends `-ZoteroDebugText`,
     * so `Zotero.debug()` / `dump()` output goes to stdout and is captured into
     * the log file regardless of this option.
     *
     * 是否在启动时打开 Zotero 的 Debug Output 窗口（追加 `-ZoteroDebug`）。
     *
     * 此项仅控制窗口。调试输出在 {@link DevServerConfig.debugLog}
     * 启用时被记录到日志文件：此时脚手架追加 `-ZoteroDebugText`，
     * `Zotero.debug()` / `dump()` 输出进 stdout 并被捕获到日志文件，
     * 与本选项无关。
     *
     * @default false
     */
    debugWindow: boolean;

    /**
     * Whether to write Zotero process debug output (stdout/stderr) to log
     * files. When enabled, Scaffold appends `-ZoteroDebugText` and writes to
     * `debugLogDir`.
     *
     * Files are named by launch time:
     * - stdout → `<dir>/zotero-<starttime>.log`
     * - stderr → `<dir>/zotero-<starttime>-stderr.log`
     *
     * 是否把 Zotero 进程的调试输出（stdout/stderr）写入日志文件。
     * 启用时脚手架追加 `-ZoteroDebugText`，并写入 `debugLogDir`。
     *
     * 日志文件按启动时间命名：
     * - stdout → `<dir>/zotero-<启动时间>.log`
     * - stderr → `<dir>/zotero-<启动时间>-stderr.log`
     *
     * @default true
     */
    debugLog: boolean;

    /**
     * Directory containing the log files written when `debugLog` is enabled.
     * Ignored when `debugLog` is false.
     *
     * 启用 `debugLog` 时日志文件的存放目录；`debugLog` 关闭时忽略。
     *
     * @default ".scaffold/logs"
     */
    debugLogDir: string;

    /**
     * The default preferences for the dev server.
     * These preferences will be set before Zotero starts.
     *
     * 开发服务器的默认首选项。
     * 这些首选项将在 Zotero 启动前设置。
     */
    prefs: Record<string, string | number | boolean>;
    /**
     * Install the plugin as a Proxy File mode.
     *
     * 以 Proxy File 方式载入插件
     *
     * @default false
     */
    asProxy: boolean;

    /**
     * Whether to run the build once before starting Zotero.
     *
     * 启动 Zotero 前是否先执行一次构建。
     *
     * @default true
     */
    prebuild: boolean;
    // keepProfileChanges: boolean;

    /**
     * Whether to create the development profile when it does not exist.
     *
     * 开发用的 profile 不存在时是否创建它。
     *
     * @default true
     */
    createProfileIfMissing: boolean;

    /**
     * The lifecycle hooks.
     *
     * 生命周期钩子。
     */
    hooks: Partial<ServeHooks>;
  };
}

export type ResolvedDevServerConfig = DevServerConfig;

export interface ServeHooks {
  "serve:init": (ctx: DevServerContext) => void | Promise<void>;
  "serve:prebuild": (ctx: DevServerContext) => void | Promise<void>;
  "serve:ready": (ctx: DevServerContext) => void | Promise<void>;
  "serve:onChanged": (ctx: DevServerContext, path: string) => void | Promise<void>;
  "serve:onReloaded": (ctx: DevServerContext) => void | Promise<void>;
  "serve:exit": (ctx: DevServerContext) => void;
}

export type BuilderContext = ContextOf<ResolvedBuildConfig>;

export type DevServerContext = ContextOf<ResolvedBuildConfig & ResolvedDevServerConfig>;
