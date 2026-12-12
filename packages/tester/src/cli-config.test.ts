import type { TestContext } from "./types.js";
import { describe, expect, it } from "vitest";
import { generateVitestConfig } from "./cli-config.js";

function makeContext(
  overrides: Partial<TestContext["config"]["test"]> = {},
): TestContext {
  return {
    config: {
      id: "my-plugin@example.com",
      dist: "dist",
      test: {
        entries: "test",
        exclude: [],
        filter: [],
        prefs: {},
        vitest: { timeout: 10000 },
        abortOnFail: false,
        headless: false,
        waitForPlugin: "() => true",
        watch: true,
        devtools: false,
        startArgs: [],
        hooks: {},
        ...overrides,
      },
    },
  } as unknown as TestContext;
}

describe("generateVitestConfig", () => {
  it("maps entries to include globs and wires the zotero pool", () => {
    const config = generateVitestConfig(makeContext());
    expect(config).toContain("include: [\"test/**/*.{spec,test}.?(c|m)[jt]s?(x)\"]");
    expect(config).toContain("import { zoteroPool } from \"zotero-plugin-scaffold/vitest\"");
    expect(config).toContain("isolate: false");
    expect(config).toContain("fileParallelism: false");
    expect(config).toContain("pluginId: \"my-plugin@example.com\"");
    expect(config).toContain("pluginDir: \"dist/addon\"");
    // the CLI wipes these dirs before the run — the pool must use them too
    expect(config).toContain("profileDir: \".scaffold/tester-profile\"");
    expect(config).toContain("dataDir: \".scaffold/tester-data\"");
  });

  it("maps abortOnFail to bail and the timeout", () => {
    const config = generateVitestConfig(makeContext({
      abortOnFail: true,
      vitest: { timeout: 30000 },
    }));
    expect(config).toContain("bail: 1");
    expect(config).toContain("testTimeout: 30000");
    expect(config).toContain("hookTimeout: 30000");
  });

  it("maps multiple entries and extra prefs", () => {
    const config = generateVitestConfig(makeContext({
      entries: ["test", "test/integration"],
      prefs: { "extensions.zotero.debug.log": 5 },
    }));
    expect(config).toContain("\"test/**/*.{spec,test}.?(c|m)[jt]s?(x)\"");
    expect(config).toContain("\"test/integration/**/*.{spec,test}.?(c|m)[jt]s?(x)\"");
    expect(config).toContain("\"extensions.zotero.debug.log\":5");
  });

  it("passes reporter and outputFile through to vitest", () => {
    const config = generateVitestConfig(makeContext({
      reporter: ["default", "junit"],
      outputFile: "test-results/junit.xml",
    }));
    expect(config).toContain("reporters: [\"default\",\"junit\"]");
    expect(config).toContain("outputFile: \"test-results/junit.xml\"");
  });

  it("extends vitest's default excludes instead of replacing them", () => {
    const config = generateVitestConfig(makeContext({
      exclude: ["test/legacy/**"],
    }));
    expect(config).toContain("import { configDefaults } from \"vitest/config\";");
    expect(config).toContain("exclude: [...new Set([...configDefaults.exclude, ...[\"test/legacy/**\"]])]");
  });

  it("normalizes a single reporter to an array", () => {
    const config = generateVitestConfig(makeContext({ reporter: "verbose" }));
    expect(config).toContain("reporters: [\"verbose\"]");
  });

  it("omits reporters/outputFile when not configured", () => {
    const config = generateVitestConfig(makeContext());
    expect(config).not.toContain("reporters");
    expect(config).not.toContain("outputFile");
  });

  it("passes test.waitForPlugin to the pool as a waitForPlugin option (legacy flag)", () => {
    const config = generateVitestConfig(makeContext({ waitForPlugin: "() => Zotero.MyPlugin.initialized" }));
    expect(config).toContain("waitForPlugin: \"() => Zotero.MyPlugin.initialized\"");
  });

  it("omits waitForPlugin for the default value", () => {
    const config = generateVitestConfig(makeContext());
    expect(config).not.toContain("waitForPlugin");
  });
});
