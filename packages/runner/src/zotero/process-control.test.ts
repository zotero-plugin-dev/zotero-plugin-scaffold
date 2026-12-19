import { beforeEach, describe, expect, it, vi } from "vitest";
import { isZoteroRunningByProfile } from "./process-control.js";

const { execSyncMock } = vi.hoisted(() => ({
  execSyncMock: vi.fn(),
}));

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
  execSyncMock.mockReset();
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
