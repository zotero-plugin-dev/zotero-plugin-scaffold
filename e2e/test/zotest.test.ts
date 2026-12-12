import type { Project } from "../helpers/project";
import { readdir } from "node:fs/promises";
import { outputFile, pathExists, readJSON } from "fs-extra/esm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCli } from "../helpers/cli";
import { readEvents } from "../helpers/events";
import { createProject } from "../helpers/project";

/** The in-Zotero assertions live in `fixture/test/`; here we see the CLI only. */

/** Artifacts of the generated tester add-on, under `<project>/.scaffold`. */
const TESTER_DIR = ".scaffold/tester";
const TESTER_ID = "zotero-plugin-tester@scaffold.local";

describe("zotest", () => {
  let project: Project;

  beforeAll(async () => {
    project = await createProject("zotest");
  });

  afterAll(async () => {
    await project.cleanup();
  });

  it("runs the fixture tests in Zotero, and leaves a complete run on disk", async () => {
    const result = await runCli("zotest", ["--no-watch"], { cwd: project.dir });

    expect(result.stdout).toContain("RUN");
    // The fixture suite runs inside vitest through the zotero pool, so the
    // summary line is vitest's own.
    expect(result.stdout).toMatch(/Tests\s+5 passed/);
    expect(result.code).toBe(0);

    for (const path of [".scaffold/tester-profile", ".scaffold/tester-data"]) {
      expect(await pathExists(project.at(path)), path).toBe(true);
    }

    const manifest = await readJSON(project.at(`${TESTER_DIR}/manifest.json`));
    expect(manifest.applications.zotero.id).toBe(TESTER_ID);
    expect(await pathExists(project.at(`${TESTER_DIR}/bootstrap.js`))).toBe(true);

    const html = await project.read(`${TESTER_DIR}/content/index.html`);
    expect(html).toContain("runtime.js");

    // Test files are bundled into content/tests/<stamp>-<flat name>-<hash>.js.
    const tests = await readdir(project.at(`${TESTER_DIR}/content/tests`));
    expect(tests).toContainEqual(expect.stringMatching(/^test_fixture\.test-[0-9a-f]{8}\.js$/));

    const events = await readEvents(project.dir);
    expect(events.slice(0, 1)).toEqual(["test:init"]);
    expect(events.filter(event => event.startsWith("build:"))).toEqual([
      "build:init",
      "build:mkdir",
      "build:copyAssets",
      "build:makeManifest",
      "build:fluent",
      "build:bundle",
      "build:done",
    ]);
    expect(events.slice(-3)).toEqual(["test:prebuild", "test:bundleTests", "test:run"]);
  });

  it("reports a failing test, and runs only the file a filter selects", async () => {
    await project.write(
      "test/second.test.ts",
      [
        "import { describe, expect, it } from \"zotero-plugin-scaffold/test\";",
        "",
        "describe(\"second suite\", () => {",
        "  it(\"passes\", () => {",
        "    expect(true).toBe(true);",
        "  });",
        "});",
        "",
        "describe(\"a failing suite\", () => {",
        "  it(\"fails\", () => {",
        "    expect(1).toBe(2);",
        "  });",
        "});",
        "",
      ].join("\n"),
    );

    try {
      const result = await runCli("zotest", ["--no-watch", "second"], { cwd: project.dir });

      expect(result.code).toBe(1);
      expect(result.stdout).toMatch(/Tests\s+1 failed/);
      expect(result.stdout).toContain("a failing suite");

      expect(result.stdout).toContain("second suite");
      expect(result.stdout).not.toContain("fixture plugin");
    }
    finally {
      await project.write("test/second.test.ts", "");
    }
  });

  it("refuses to run when no test file matches, instead of passing silently", async () => {
    const result = await runCli("zotest", ["--no-watch", "no-such-filter"], { cwd: project.dir });

    expect(result.code).toBe(1);
    // vitest echoes the filters it was given, which is how the CLI's
    // `test.filter` forwarding is visible without booting Zotero.
    expect(result.stdout).toContain("No test files found");
    expect(result.stdout).toContain("filter: no-such-filter");
  });
});

describe("zotest: configuration", () => {
  let project: Project;

  beforeAll(async () => {
    project = await createProject("zotest-config");

    const config = await project.read("zotero-plugin.config.ts");
    await project.write(
      "zotero-plugin.config.ts",
      config
        .replace(
          "waitForPlugin: \"() => !!Zotero.ScaffoldFixture\"",
          "waitForPlugin: \"() => !!Zotero.SomethingThatNeverExists\"",
        )
        .replace(
          "    watch: false,",
          "    watch: false,\n    vitest: { timeout: 25_000 },",
        )
        // Stops after the config is written and before vitest is spawned.
        .replace(
          "      \"test:run\": ev(\"test:run\"),",
          "      \"test:run\": () => process.exit(0),",
        ),
    );

    await outputFile(project.at("test/other.test.ts"), "export {};\n");
  });

  afterAll(async () => {
    await project.cleanup();
  });

  it("writes the pool settings into the generated vitest config", async () => {
    const result = await runCli("zotest", ["--no-watch"], { cwd: project.dir });

    expect(result.code).toBe(0);

    const generated = await project.read(".scaffold/vitest.config.ts");
    // The run options live in the vitest config, so changing them needs no
    // rebundle of the tester plugin.
    expect(generated).toContain("testTimeout: 25000");
    expect(generated).toContain("waitForPlugin: \"() => !!Zotero.SomethingThatNeverExists\"");
    // The pool tops up vitest's default excludes rather than replacing them.
    expect(generated).toContain("configDefaults.exclude");
    expect(generated).toContain("\"test/**/*.{spec,test}.?(c|m)[jt]s?(x)\"");
    // Dir wrappers agree with the ones the CLI wiped (constant.ts), and the
    // plugin under test is the built one.
    expect(generated).toContain("profileDir: \".scaffold/tester-profile\"");
    expect(generated).toContain("dataDir: \".scaffold/tester-data\"");
    expect(generated).toContain("pluginDir: \"dist/addon\"");
    expect(generated).toContain("isolate: false");
  });

  it("never started Zotero", async () => {
    // The CLI wipes the profile before the run, but only the pool would boot it.
    expect(await pathExists(project.at(".scaffold/tester-profile"))).toBe(true);
    expect(await pathExists(project.at(".scaffold/tester-profile/prefs.js"))).toBe(false);
    expect(await pathExists(project.at(TESTER_DIR))).toBe(false);
  });
});
