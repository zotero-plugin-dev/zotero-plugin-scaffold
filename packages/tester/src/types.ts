import type { ContextOf } from "@zotero-plugin/config";
import type { ResolvedBuildConfig } from "@zotero-plugin/core";
import type { Merge } from "@zotero-plugin/utils";

export interface TestConfig {
  test: {
    /**
     * The test source code directories, starting from the root directory of the
     * project. All `*.spec.*` and `*.test.*` files below these directories are
     * bundled and executed, in alphabetical order.
     *
     * `test.exclude` drops some of the files again, and the positional arguments
     * of `zotero-plugin test` narrow a single run down.
     *
     * 测试源码目录，从项目的根目录开始。
     * 这些目录中的所有 `*.spec.*` 和 `*.test.*` 文件将被执行。
     * 文件将按字母顺序排序。
     *
     * `test.exclude` 用于再次排除其中部分文件，`zotero-plugin test` 的
     * 位置参数则用于缩小单次运行的范围。
     *
     * @default "test"
     */
    entries: string | string[];

    /**
     * The glob patterns to skip after `entries` selected the test files, like
     * `exclude` in Vitest and Rstest.
     *
     * 在 `entries` 选出测试文件后需要跳过的 `glob` 模式，类似 Vitest 与
     * Rstest 中的 `exclude`。
     *
     * @default ["**\/node_modules/**", "**\/.git/**"]
     */
    exclude: string[];

    /**
     * Only run the test files whose path contains one of the filters, like the
     * positional arguments of `vitest run [...filters]` and `rstest [...filters]`.
     *
     * The positional arguments of `zotero-plugin test` are what normally fills
     * this list, so it is usually left empty.
     *
     * 仅运行路径中包含任一过滤字符串的测试文件，类似 `vitest run [...filters]`
     * 与 `rstest [...filters]` 的位置参数。
     *
     * 通常由 `zotero-plugin test` 的位置参数来填充此列表，因此一般留空。
     *
     * @default []
     */
    filter: string[];

    /**
     * The default preferences for the test.
     * These preferences will be set before the test starts.
     *
     * 测试的默认首选项。
     * 这些首选项将在测试开始前设置。
     */
    prefs: Record<string, string | boolean | number>;

    vitest: {
      /**
       * The timeout of a single test, in milliseconds. Passed through to
       * vitest's `testTimeout` and `hookTimeout`.
       *
       * 单个测试的超时时间（毫秒），原样传递给 vitest 的 `testTimeout`
       * 与 `hookTimeout`。
       *
       * @default 10000
       */
      timeout: number;
    };

    /**
     * Vitest reporters to use for the test run.
     * Passed through to vitest's `reporters` option, e.g. "default", "verbose",
     * "junit" or "json".
     *
     * 测试报告器，原样传递给 vitest 的 `reporters` 选项
     * （如 "default"、"verbose"、"junit"、"json"）。
     */
    reporter?: string | string[];

    /**
     * Write the test report to a file. Passed through to vitest's `outputFile`
     * option (e.g. `test-results/junit.xml`, `test-results/report.json`).
     *
     * 测试报告输出文件路径，原样传递给 vitest 的 `outputFile` 选项。
     */
    outputFile?: string;

    /**
     * Abort the test when the first test fails.
     *
     * 当第一个测试失败时中止测试。
     *
     * @default false
     */
    abortOnFail: boolean;

    /**
     * Watch source and test file changes,
     * and re-run tests when files change.
     *
     * If this set to false, Zotero will exit
     * when test completed.
     *
     * 当源码或测试代码变更时自动重新运行测试。
     *
     * 若此选项设置为 false，Zotero 将在测试结束后立即退出。
     *
     * @default true (false in ci or AI agents)
     */
    watch: boolean;

    /**
     * Run Zotero in headless mode.
     *
     * - Supported for Linux only.
     * - Default to true when in CI environments.
     *
     * 使用无头模式运行 Zotero。
     *
     * - 仅支持 Linux
     * - 在 CI 模式下，默认为 true
     *
     * @default false (true in ci)
     */
    headless: boolean;

    /**
     * Function string that returns the initialization status of the plugin.
     *
     * If set, the test will wait until the function returns true before running the test.
     *
     * 返回插件初始化状态的函数字符串。
     *
     * 如果设置，测试将等待函数返回 true 后再运行测试。
     *
     * @default "() => true"
     */
    waitForPlugin: string;

    /**
     * Open devtool on Zotero start.
     *
     * Unlike `devServer.devtools`, this defaults to `false` so that test runs
     * stay headless-friendly; enable it explicitly when debugging tests.
     *
     * 在 Zotero 启动时打开 devtool。
     *
     * 与 `devServer.devtools` 不同，此项默认为 `false`，以便测试保持对无头
     * 环境的友好性；调试测试时请显式开启。
     *
     * @default false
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
     * The lifecycle hooks.
     *
     * 生命周期钩子。
     */
    hooks: Partial<TestHooks>;
  };
}

export type ResolvedTestConfig = Merge<TestConfig, {
  test: { entries: string[] };
}>;

export interface TestHooks {
  "test:init": (ctx: TestContext) => void | Promise<void>;
  "test:prebuild": (ctx: TestContext) => void | Promise<void>;
  "test:bundleTests": (ctx: TestContext) => void | Promise<void>;
  "test:run": (ctx: TestContext) => void | Promise<void>;
  "test:exit": (ctx: TestContext) => void;
}

/**
 * The context of the test command.
 *
 * It only takes `build` and `test`, so the test command is decoupled from the
 * dev-server configuration.
 */
export type TestContext = ContextOf<ResolvedBuildConfig & ResolvedTestConfig>;
