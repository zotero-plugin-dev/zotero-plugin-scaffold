import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanupOldLogs, ZoteroRunner } from "./zotero-runner.js";

const { findZoteroBinaryMock } = vi.hoisted(() => ({
  findZoteroBinaryMock: vi.fn(),
}));

vi.mock("./zotero/binary-locator.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./zotero/binary-locator.js")>();
  return {
    ...actual,
    findZoteroBinary: findZoteroBinaryMock,
  };
});

beforeEach(() => {
  findZoteroBinaryMock.mockReset();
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
