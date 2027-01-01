import process from "node:process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isPidRunning,
  isZoteroRunningByProfile,
  killZoteroByProfile,
  waitForPidExit,
} from "./process-control.js";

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

function mockPidProbe(isRunning: (pid: number) => boolean) {
  return vi.spyOn(process, "kill").mockImplementation(((pid: number) => {
    if (isRunning(pid))
      return true;
    const error = new Error("no such process") as NodeJS.ErrnoException;
    error.code = "ESRCH";
    throw error;
  }) as typeof process.kill);
}

beforeEach(() => {
  execSyncMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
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

describe("killZoteroByProfile (non-Windows)", () => {
  it("force kills processes referencing the profile path", () => {
    killZoteroByProfile("/tmp/prof");

    expect(execSyncMock).toHaveBeenCalledWith("pkill -9 -f \"/tmp/prof\"");
  });

  it("swallows errors when no matching process exists", () => {
    execSyncMock.mockImplementation(() => {
      throw new Error("no process");
    });

    expect(() => killZoteroByProfile("/tmp/prof")).not.toThrow();
  });
});

describe("isPidRunning", () => {
  it("maps ESRCH to false and EPERM to true", () => {
    const kill = vi.spyOn(process, "kill");
    const esrch = Object.assign(new Error("gone"), { code: "ESRCH" });
    const eperm = Object.assign(new Error("denied"), { code: "EPERM" });

    kill.mockImplementationOnce(() => {
      throw esrch;
    });
    expect(isPidRunning(111)).toBe(false);

    kill.mockImplementationOnce(() => {
      throw eperm;
    });
    expect(isPidRunning(222)).toBe(true);
  });
});

describe("waitForPidExit", () => {
  it("polls until the pid disappears", async () => {
    vi.useFakeTimers();
    let running = true;
    const kill = mockPidProbe(() => running);

    const wait = waitForPidExit(333, { intervalMs: 250 });

    expect(kill).toHaveBeenCalledTimes(1);
    running = false;
    await vi.advanceTimersByTimeAsync(250);
    await expect(wait).resolves.toBeUndefined();
    expect(kill).toHaveBeenCalledTimes(2);
  });

  it("rejects with the pid when the timeout expires", async () => {
    vi.useFakeTimers();
    mockPidProbe(() => true);

    const wait = waitForPidExit(444, { intervalMs: 250, timeoutMs: 750 });
    const outcome = wait.then(
      () => undefined,
      (error: unknown) => error,
    );

    await vi.advanceTimersByTimeAsync(750);
    const error = await outcome;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(
      "Timed out after 750ms waiting for process 444 to exit",
    );
  });
});
