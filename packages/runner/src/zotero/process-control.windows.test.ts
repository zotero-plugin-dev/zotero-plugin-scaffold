import { beforeEach, describe, expect, it, vi } from "vitest";
import { isPidAlive } from "./process-control.js";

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
    isWindows: true,
    isMacOS: false,
    isLinux: false,
  };
});

beforeEach(() => {
  execSyncMock.mockReset();
});

describe("isPidAlive (Windows)", () => {
  it("matches the exact PID column, not a prefix of another PID", () => {
    execSyncMock.mockReturnValue("zotero.exe  1234 Console  1  50,000 K\r\n");

    expect(isPidAlive(123)).toBe(false);
  });

  it("returns true when the exact PID column is present", () => {
    execSyncMock.mockReturnValue("zotero.exe  123 Console  1  50,000 K\r\n");

    expect(isPidAlive(123)).toBe(true);
  });

  it("returns false when there is no matching task row", () => {
    execSyncMock.mockReturnValue("INFO: No tasks are running which match the specified criteria.\r\n");

    expect(isPidAlive(123)).toBe(false);
  });
});
