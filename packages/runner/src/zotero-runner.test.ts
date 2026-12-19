import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZoteroRunner } from "./zotero-runner.js";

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
