import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RUN_MONITOR_PLUGIN_ID,
  writeRunMonitorPlugin,
} from "./run-monitor.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "zps-run-monitor-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

interface StartupHarnessOptions {
  env?: Record<string, string>;
  request?: Record<string, unknown>;
  profile?: string;
  pid?: number;
  bootstrap: string;
  runDir: string;
}

function createStartupHarness(options: StartupHarnessOptions) {
  const files = new Map<string, string>();
  const requestPath = `${options.runDir}/request.json`;
  if (options.request !== undefined)
    files.set(requestPath, JSON.stringify(options.request));

  const env = options.env ?? {};
  const profile = options.profile ?? "/profiles/default";
  const pid = options.pid ?? 4242;
  const quit = vi.fn();
  const getContentsAsync = vi.fn(async (path: string) => {
    const contents = files.get(path);
    if (contents === undefined)
      throw new Error(`missing ${path}`);
    return contents;
  });
  const putContentsAsync = vi.fn(async (path: string, contents: string) => {
    files.set(path, contents);
  });

  const context = {
    Cc: {
      "@mozilla.org/process/environment;1": {
        getService: vi.fn(() => ({
          get: (key: string) => env[key] ?? "",
        })),
      },
    },
    Ci: {
      nsIEnvironment: {},
    },
    Services: {
      appinfo: { processID: pid },
      dirsvc: {
        get: vi.fn(() => ({ path: profile })),
      },
    },
    Zotero: {
      File: {
        getContentsAsync,
        putContentsAsync,
      },
      Utilities: {
        Internal: {
          quit,
        },
      },
    },
  };

  vm.runInNewContext(options.bootstrap, context);
  return {
    files,
    getContentsAsync,
    putContentsAsync,
    quit,
    startup: (context as unknown as { startup: () => Promise<void> }).startup,
  };
}

describe("run monitor plugin", () => {
  it("writes a Zotero 7 manifest and bootstrap script", () => {
    writeRunMonitorPlugin(root);

    const manifest = JSON.parse(
      readFileSync(join(root, "manifest.json"), "utf8"),
    );
    expect(manifest).toMatchObject({
      manifest_version: 2,
      applications: {
        zotero: {
          id: RUN_MONITOR_PLUGIN_ID,
          strict_max_version: "999.*.*",
        },
      },
    });

    const bootstrap = readFileSync(join(root, "bootstrap.js"), "utf8");
    expect(bootstrap).toContain("async function startup()");
    expect(bootstrap).toContain("SCAFFOLD_RUN_DIR");
    expect(bootstrap).toContain("SCAFFOLD_RUN_TOKEN");
  });

  it("writes the verified pid and token into instance.json", async () => {
    writeRunMonitorPlugin(root);
    const bootstrap = readFileSync(join(root, "bootstrap.js"), "utf8");
    const runDir = "/tmp/scaffold-run";
    const harness = createStartupHarness({
      bootstrap,
      runDir,
      env: {
        SCAFFOLD_RUN_DIR: runDir,
        SCAFFOLD_RUN_TOKEN: "token-1",
      },
      request: {
        token: "token-1",
        profile: "/profiles/default",
      },
      pid: 4242,
    });

    await harness.startup();

    const instance = JSON.parse(
      harness.files.get(`${runDir}/instance.json`) ?? "{}",
    );
    expect(instance).toMatchObject({ token: "token-1", pid: 4242 });
    expect(typeof instance.time).toBe("number");
    expect(harness.quit).not.toHaveBeenCalled();
  });

  it("silently ignores a mismatched request token or profile", async () => {
    writeRunMonitorPlugin(root);
    const runDir = "/tmp/scaffold-run";
    const bootstrap = `
      ${readFileSync(join(root, "bootstrap.js"), "utf8")}
    `;
    const wrongToken = createStartupHarness({
      bootstrap,
      runDir,
      env: {
        SCAFFOLD_RUN_DIR: runDir,
        SCAFFOLD_RUN_TOKEN: "token-1",
      },
      request: {
        token: "token-2",
        profile: "/profiles/default",
      },
    });
    const wrongProfile = createStartupHarness({
      bootstrap,
      runDir,
      env: {
        SCAFFOLD_RUN_DIR: runDir,
        SCAFFOLD_RUN_TOKEN: "token-1",
      },
      request: {
        token: "token-1",
        profile: "/profiles/other",
      },
    });

    await wrongToken.startup();
    await wrongProfile.startup();

    expect(wrongToken.putContentsAsync).not.toHaveBeenCalled();
    expect(wrongToken.quit).not.toHaveBeenCalled();
    expect(wrongProfile.putContentsAsync).not.toHaveBeenCalled();
    expect(wrongProfile.quit).not.toHaveBeenCalled();
  });

  it("gracefully quits only when request.quit equals this process pid", async () => {
    writeRunMonitorPlugin(root);
    const bootstrap = readFileSync(join(root, "bootstrap.js"), "utf8");
    const runDir = "/tmp/scaffold-run";
    const matching = createStartupHarness({
      bootstrap,
      runDir,
      env: {
        SCAFFOLD_RUN_DIR: runDir,
        SCAFFOLD_RUN_TOKEN: "token-1",
      },
      request: {
        token: "token-1",
        profile: "/profiles/default",
        quit: 4242,
      },
      pid: 4242,
    });
    const otherPid = createStartupHarness({
      bootstrap,
      runDir,
      env: {
        SCAFFOLD_RUN_DIR: runDir,
        SCAFFOLD_RUN_TOKEN: "token-1",
      },
      request: {
        token: "token-1",
        profile: "/profiles/default",
        quit: 9999,
      },
      pid: 4242,
    });

    await matching.startup();
    await otherPid.startup();

    expect(matching.quit).toHaveBeenCalledOnce();
    expect(matching.quit).toHaveBeenCalledWith(false);
    expect(otherPid.putContentsAsync).toHaveBeenCalledOnce();
    expect(otherPid.quit).not.toHaveBeenCalled();
  });
});
