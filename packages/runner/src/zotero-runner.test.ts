import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanupOldLogs, isZoteroRunningByProfile, ZoteroRunner } from "./zotero-runner.js";

const { findZoteroBinaryMock, execSyncMock } = vi.hoisted(() => ({
  findZoteroBinaryMock: vi.fn(),
  execSyncMock: vi.fn(),
}));

vi.mock("./zotero/binary-locator.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./zotero/binary-locator.js")>();
  return {
    ...actual,
    findZoteroBinary: findZoteroBinaryMock,
  };
});

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    execSync: execSyncMock,
  };
});

vi.mock("std-env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("std-env")>();
  return {
    ...actual,
    isWindows: false,
    isMacOS: false,
    isLinux: true,
  };
});

beforeEach(() => {
  findZoteroBinaryMock.mockReset();
  execSyncMock.mockReset();
});

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempLogDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "zps-logs-"));
  tempDirs.push(dir);
  return dir;
}

describe("runner constructor", () => {
  it("throws when an explicit binary path does not exist", () => {
    expect(() => new ZoteroRunner({
      binary: {
        path: join(tmpdir(), "zps-missing-zotero-binary"),
      },
      profile: {
        path: join(tmpdir(), "zps-profile"),
      },
      plugins: {
        list: [],
      },
    })).toThrow("Zotero binary not found.");
  });

  it("throws when no binary path is provided and auto-detection is disabled", () => {
    expect(() => new ZoteroRunner({
      binary: {
        autoDetect: false,
      },
      profile: {
        path: join(tmpdir(), "zps-profile"),
      },
      plugins: {
        list: [],
      },
    })).toThrow("No Zotero binary path provided, and auto-detection is disabled.");
    expect(findZoteroBinaryMock).not.toHaveBeenCalled();
  });

  it("auto-detects the binary when no path is provided and autoDetect is omitted", () => {
    findZoteroBinaryMock.mockReturnValue({ path: "/fake/zotero" });

    const runner = new ZoteroRunner({});

    expect(findZoteroBinaryMock).toHaveBeenCalledTimes(1);
    expect(runner.binaryInfo.path).toBe("/fake/zotero");
  });

  it("defaults the profile path when none is provided", () => {
    findZoteroBinaryMock.mockReturnValue({ path: "/fake/zotero" });

    const runner = new ZoteroRunner({});
    const options = (runner as unknown as { options: { profile: { path: string } } }).options;

    expect(options.profile.path).toBe("./.scaffold/profile");
  });
});

describe("cleanupOldLogs", () => {
  it("removes old zotero logs and keeps fresh & unrelated files", async () => {
    const dir = makeTempLogDir();
    const oldOut = join(dir, "zotero-20240101-000000.log");
    const oldErr = join(dir, "zotero-20240101-000000-stderr.log");
    const freshOut = join(dir, "zotero-20250827-175034.log");
    const unrelated = join(dir, "other.log");

    writeFileSync(oldOut, "old");
    writeFileSync(oldErr, "old");
    writeFileSync(freshOut, "fresh");
    writeFileSync(unrelated, "unrelated");

    const oldTime = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    utimesSync(oldOut, oldTime, oldTime);
    utimesSync(oldErr, oldTime, oldTime);

    await cleanupOldLogs(dir);

    expect(existsSync(oldOut)).toBe(false);
    expect(existsSync(oldErr)).toBe(false);
    expect(existsSync(freshOut)).toBe(true);
    expect(existsSync(unrelated)).toBe(true);
  });

  it("ignores a missing directory", async () => {
    const dir = join(tmpdir(), "zps-logs-missing", String(Date.now()));
    await expect(cleanupOldLogs(dir)).resolves.toBeUndefined();
  });

  it("does not touch files outside the zotero-*.log glob", async () => {
    const dir = makeTempLogDir();
    const notZotero = join(dir, "scaffold.log");
    writeFileSync(notZotero, "x");

    await cleanupOldLogs(dir);

    expect(existsSync(notZotero)).toBe(true);
    expect(readdirSync(dir)).toEqual(["scaffold.log"]);
  });
});

describe("isZoteroRunningByProfile (non-Windows)", () => {
  it("matches a zotero process with the profile path and escapes regex metacharacters", () => {
    execSyncMock.mockReturnValue("");

    expect(isZoteroRunningByProfile("/tmp/prof[1].test")).toBe(true);
    expect(execSyncMock).toHaveBeenCalledWith(
      "pgrep -f \"(^|/)zotero[^/[:space:]]*([[:space:]]|$).*/tmp/prof\\[1\\]\\.test\"",
      { stdio: "ignore" },
    );
  });

  it("returns false when pgrep finds no matching process", () => {
    execSyncMock.mockImplementation(() => {
      throw new Error("no process");
    });

    expect(isZoteroRunningByProfile("/tmp/prof")).toBe(false);
  });
});

describe("temporary plugin addon id mapping", () => {
  function makeRunner(list: { id: string; sourceDir: string }[]) {
    findZoteroBinaryMock.mockReturnValue({ path: "/fake/zotero" });
    return new ZoteroRunner({
      plugins: { list },
    });
  }

  it("reloads using the addon id reported by installTemporaryAddon", async () => {
    const runner = makeRunner([
      { id: "declared-id", sourceDir: "./relative-src" },
    ]);
    const installTemporaryAddon = vi.fn().mockResolvedValue({
      addon: { id: "manifest-id" },
    });
    const reloadAddon = vi.fn().mockResolvedValue(undefined);
    (runner as unknown as { remoteFirefox: unknown }).remoteFirefox = {
      installTemporaryAddon,
      reloadAddon,
    };

    await (runner as unknown as { installTemporaryPlugins: () => Promise<void> }).installTemporaryPlugins();
    const result = await runner.reloadTemporaryPluginBySourceDir("./relative-src");

    expect(installTemporaryAddon).toHaveBeenCalledWith(resolve("./relative-src"));
    expect(reloadAddon).toHaveBeenCalledWith("manifest-id");
    expect(result).toEqual({ sourceDir: "./relative-src", reloadError: undefined });
  });

  it("falls back to the declared plugin id when the plugin was not installed as temporary", async () => {
    const runner = makeRunner([
      { id: "declared-id", sourceDir: "./proxy-src" },
    ]);
    const reloadAddon = vi.fn().mockResolvedValue(undefined);
    (runner as unknown as { remoteFirefox: unknown }).remoteFirefox = { reloadAddon };

    const result = await runner.reloadTemporaryPluginBySourceDir("./proxy-src");

    expect(reloadAddon).toHaveBeenCalledWith("declared-id");
    expect(result).toEqual({ sourceDir: "./proxy-src", reloadError: undefined });
  });

  it("returns an error when neither an installed nor a declared id exists", async () => {
    const runner = makeRunner([]);
    const reloadAddon = vi.fn();
    (runner as unknown as { remoteFirefox: unknown }).remoteFirefox = { reloadAddon };

    const result = await runner.reloadTemporaryPluginBySourceDir("./unknown");

    expect(reloadAddon).not.toHaveBeenCalled();
    expect(result.reloadError).toBeInstanceOf(Error);
  });
});
