import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acquireRunDir,
  isPidRunning,
  releaseRunDir,
  waitForPidExit,
} from "./run-identity.js";

let root: string;

function makeProfilePath(): string {
  const profilePath = join(root, "profile");
  mkdirSync(profilePath, { recursive: true });
  return profilePath;
}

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
  root = mkdtempSync(join(tmpdir(), "zps-run-identity-"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe("acquireRunDir", () => {
  it("creates the sibling run directory and writes this process as owner", () => {
    const profilePath = makeProfilePath();

    const acquired = acquireRunDir(profilePath);

    expect(acquired.runDir).toBe(`${profilePath}.scaffold-run`);
    const owner = JSON.parse(
      readFileSync(join(acquired.runDir, "owner.json"), "utf8"),
    );
    expect(owner).toEqual({ pid: process.pid, token: acquired.token });
  });

  it("rejects a live owner with its pid and the run directory path", () => {
    const profilePath = makeProfilePath();
    const acquired = acquireRunDir(profilePath);

    expect(() => acquireRunDir(profilePath)).toThrow(
      `this profile already has an active scaffold run (pid ${process.pid}): ${acquired.runDir}`,
    );
  });

  it("reclaims a stale lock once and replaces its owner", () => {
    const profilePath = makeProfilePath();
    const runDir = `${profilePath}.scaffold-run`;
    mkdirSync(runDir);
    writeFileSync(
      join(runDir, "owner.json"),
      JSON.stringify({ pid: 424242, token: "stale-token" }),
    );
    mockPidProbe(pid => pid !== 424242);

    const acquired = acquireRunDir(profilePath);

    expect(acquired.token).not.toBe("stale-token");
    const owner = JSON.parse(
      readFileSync(join(runDir, "owner.json"), "utf8"),
    );
    expect(owner).toEqual({ pid: process.pid, token: acquired.token });
  });

  it("does not remove an unreadable lock without a provably dead owner", () => {
    const profilePath = makeProfilePath();
    const runDir = `${profilePath}.scaffold-run`;
    mkdirSync(runDir);
    writeFileSync(join(runDir, "owner.json"), "{");

    expect(() => acquireRunDir(profilePath)).toThrow(
      `this profile already has an active scaffold run (pid unknown): ${runDir}`,
    );
    expect(existsSync(runDir)).toBe(true);
  });
});

describe("releaseRunDir", () => {
  it("removes the lock directory recursively", () => {
    const profilePath = makeProfilePath();
    const { runDir } = acquireRunDir(profilePath);
    mkdirSync(join(runDir, "monitor"));
    writeFileSync(join(runDir, "monitor", "manifest.json"), "{}");

    releaseRunDir(runDir);

    expect(existsSync(runDir)).toBe(false);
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
