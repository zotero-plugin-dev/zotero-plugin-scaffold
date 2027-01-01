import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZoteroRunner } from "./zotero-runner.js";

const {
  findFreeTcpPortMock,
  findZoteroBinaryMock,
  isZoteroRunningByProfileMock,
  killZoteroByProfileMock,
  spawnMock,
} = vi.hoisted(() => ({
  findFreeTcpPortMock: vi.fn(),
  findZoteroBinaryMock: vi.fn(),
  isZoteroRunningByProfileMock: vi.fn(),
  killZoteroByProfileMock: vi.fn(),
  spawnMock: vi.fn(),
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: spawnMock,
  };
});

vi.mock("./zotero/binary-locator.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./zotero/binary-locator.js")>();
  return {
    ...actual,
    findZoteroBinary: findZoteroBinaryMock,
  };
});

vi.mock("./zotero/remote-zotero.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./zotero/remote-zotero.js")>();
  return {
    ...actual,
    findFreeTcpPort: findFreeTcpPortMock,
  };
});

vi.mock("./zotero/process-control.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./zotero/process-control.js")>();
  return {
    ...actual,
    isZoteroRunningByProfile: isZoteroRunningByProfileMock,
    killZoteroByProfile: killZoteroByProfileMock,
  };
});

const FAKE_ZOTERO_PID = 54321;

interface FakeChild extends EventEmitter {
  pid: number;
  stdout: EventEmitter;
  stderr: EventEmitter;
  kill: ReturnType<typeof vi.fn>;
}

interface MockRemote {
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  getMainProcessInfo: ReturnType<typeof vi.fn>;
  requestGracefulQuit: ReturnType<typeof vi.fn>;
  installTemporaryAddon: ReturnType<typeof vi.fn>;
  reloadAddon: ReturnType<typeof vi.fn>;
}

let root: string;

function mockPidProbe(
  isRunning: (pid: number) => boolean,
  onKill?: (pid: number) => void,
) {
  return vi.spyOn(process, "kill").mockImplementation(((pid: number, signal?: string | number) => {
    if (signal === 0) {
      if (isRunning(pid))
        return true;
      const error = new Error("no such process") as NodeJS.ErrnoException;
      error.code = "ESRCH";
      throw error;
    }
    onKill?.(pid);
    return true;
  }) as typeof process.kill);
}

function queueChildEvent(
  event: "spawn" | "error",
  error?: Error,
): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.pid = 10101;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = vi.fn();
  Promise.resolve().then(() => {
    if (event === "error")
      child.emit("error", error);
    else
      child.emit("spawn");
  });
  return child;
}

function createRunner(profilePath: string): {
  runner: ZoteroRunner;
  remote: MockRemote;
} {
  findZoteroBinaryMock.mockReturnValue({
    path: "/fake/zotero",
    version: "7.0.0",
  });
  const runner = new ZoteroRunner({
    profile: {
      path: profilePath,
      createIfMissing: true,
    },
    plugins: {
      asProxy: true,
      list: [],
    },
  });
  const remote: MockRemote = {
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn(),
    getMainProcessInfo: vi.fn().mockResolvedValue({
      pid: FAKE_ZOTERO_PID,
      consoleActor: "server1.conn0.console1",
    }),
    requestGracefulQuit: vi.fn().mockResolvedValue(undefined),
    installTemporaryAddon: vi.fn(),
    reloadAddon: vi.fn().mockResolvedValue(undefined),
  };
  (runner as unknown as { remoteFirefox: MockRemote }).remoteFirefox = remote;
  return { runner, remote };
}

function skipProfileSetup(runner: ZoteroRunner): void {
  (runner as unknown as { setupProfile: () => Promise<void> }).setupProfile
    = vi.fn().mockResolvedValue(undefined);
}

async function startVerifiedRunner() {
  const profilePath = join(root, "profile");
  const { runner, remote } = createRunner(profilePath);
  skipProfileSetup(runner);
  spawnMock.mockImplementationOnce(
    () => queueChildEvent("spawn") as unknown as ChildProcessWithoutNullStreams,
  );

  await runner.run();

  return {
    profilePath,
    remote,
    runner,
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "zps-runner-lifecycle-"));
  findFreeTcpPortMock.mockResolvedValue(45678);
  spawnMock.mockReset();
  findZoteroBinaryMock.mockReset();
  findFreeTcpPortMock.mockClear();
  isZoteroRunningByProfileMock.mockReset();
  killZoteroByProfileMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe("zoteroRunner verified startup", () => {
  it("rejects on spawn error and disconnects", async () => {
    const profilePath = join(root, "profile");
    const { runner, remote } = createRunner(profilePath);
    skipProfileSetup(runner);
    const spawnError = Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
    spawnMock.mockImplementationOnce(() => queueChildEvent("error", spawnError) as unknown as ChildProcessWithoutNullStreams);

    await expect(runner.run()).rejects.toThrow("spawn ENOENT");

    expect(remote.connect).not.toHaveBeenCalled();
    expect(remote.disconnect).toHaveBeenCalledOnce();
    expect(runner.pid).toBeUndefined();
    expect(existsSync(`${profilePath}.scaffold-run`)).toBe(false);
  });

  it("passes a spawn-error abort callback to RemoteFirefox.connect", async () => {
    const profilePath = join(root, "profile");
    const { runner, remote } = createRunner(profilePath);
    skipProfileSetup(runner);
    let child!: FakeChild;
    spawnMock.mockImplementationOnce(() => {
      child = queueChildEvent("spawn");
      return child as unknown as ChildProcessWithoutNullStreams;
    });
    remote.connect.mockImplementation((_port: number, shouldAbort: () => boolean) => {
      expect(shouldAbort()).toBe(false);
      child.emit("error", new Error("late spawn failure"));
      expect(shouldAbort()).toBe(true);
      throw new Error("Zotero startup aborted");
    });

    await expect(runner.run()).rejects.toThrow("startup aborted");
    expect(remote.disconnect).toHaveBeenCalledOnce();
  });

  it("verifies the RDP parent process pid without run files or monitor plugins", async () => {
    const profilePath = join(root, "profile");
    const { runner, remote } = await startVerifiedRunner();

    const spawnOptions = spawnMock.mock.calls[0]?.[2] as {
      env: Record<string, string | undefined>;
    };

    expect(spawnOptions.env.SCAFFOLD_RUN_DIR).toBeUndefined();
    expect(spawnOptions.env.SCAFFOLD_RUN_TOKEN).toBeUndefined();
    expect(remote.installTemporaryAddon).not.toHaveBeenCalled();
    expect(remote.reloadAddon).not.toHaveBeenCalled();
    expect(remote.getMainProcessInfo).toHaveBeenCalledOnce();
    expect(existsSync(`${profilePath}.scaffold-run`)).toBe(false);
    expect(runner.pid).toBe(FAKE_ZOTERO_PID);
  });

  it("delegates profile running checks to process-control", async () => {
    const profilePath = join(root, "profile");
    const { runner } = await startVerifiedRunner();
    isZoteroRunningByProfileMock.mockReturnValue(true);

    expect(runner.isRunning()).toBe(true);
    expect(isZoteroRunningByProfileMock).toHaveBeenCalledWith(profilePath);
  });

  it("rejects and disconnects when the RDP parent process cannot be read", async () => {
    const profilePath = join(root, "profile");
    const { runner, remote } = createRunner(profilePath);
    skipProfileSetup(runner);
    remote.getMainProcessInfo.mockRejectedValueOnce(new Error("no parent process"));
    spawnMock.mockImplementationOnce(() => queueChildEvent("spawn") as unknown as ChildProcessWithoutNullStreams);

    await expect(runner.run()).rejects.toThrow("no parent process");

    expect(runner.pid).toBeUndefined();
    expect(remote.disconnect).toHaveBeenCalledOnce();
  });
});

describe("zoteroRunner.close", () => {
  it("requests graceful quit for the verified pid and is idempotent", async () => {
    const { remote, runner } = await startVerifiedRunner();
    let alive = true;
    mockPidProbe(() => alive);
    remote.requestGracefulQuit.mockImplementation(async () => {
      alive = false;
    });

    const closing = runner.exit();

    expect(runner.exit()).toBe(closing);
    expect(runner.exit()).toBe(closing);
    await closing;

    expect(remote.requestGracefulQuit).toHaveBeenCalledOnce();
    expect(remote.disconnect).toHaveBeenCalledOnce();
    expect(killZoteroByProfileMock).not.toHaveBeenCalled();
    expect(runner.exit()).toBe(closing);
    await expect(runner.exit()).resolves.toBeUndefined();
  });

  it("falls back to killing the verified pid when graceful shutdown times out", async () => {
    vi.useFakeTimers();
    const { remote, runner } = await startVerifiedRunner();
    let alive = true;
    const kill = mockPidProbe(
      () => alive,
      () => {
        alive = false;
      },
    );

    const closing = runner.exit();
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(closing).resolves.toBeUndefined();

    expect(remote.requestGracefulQuit).toHaveBeenCalledOnce();
    expect(kill).toHaveBeenCalledWith(FAKE_ZOTERO_PID);
    expect(killZoteroByProfileMock).not.toHaveBeenCalled();
    expect(remote.disconnect).toHaveBeenCalledOnce();
  });

  it("falls back to profile kill when killing the verified pid fails", async () => {
    vi.useFakeTimers();
    const { profilePath, remote, runner } = await startVerifiedRunner();
    let alive = true;
    const kill = vi.spyOn(process, "kill").mockImplementation(((pid: number, signal?: string | number) => {
      if (signal === 0) {
        if (alive)
          return true;
        const error = new Error("no such process") as NodeJS.ErrnoException;
        error.code = "ESRCH";
        throw error;
      }
      throw new Error(`cannot kill ${pid}`);
    }) as typeof process.kill);
    killZoteroByProfileMock.mockImplementation(() => {
      alive = false;
    });

    const closing = runner.exit();
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(closing).resolves.toBeUndefined();

    expect(kill).toHaveBeenCalledWith(FAKE_ZOTERO_PID);
    expect(killZoteroByProfileMock).toHaveBeenCalledWith(profilePath);
    expect(remote.disconnect).toHaveBeenCalledOnce();
  });

  it("skips the graceful wait when the request fails and kills the verified pid", async () => {
    const { remote, runner } = await startVerifiedRunner();
    let alive = true;
    mockPidProbe(
      () => alive,
      () => {
        alive = false;
      },
    );
    remote.requestGracefulQuit.mockRejectedValueOnce(new Error("RDP failed"));

    await expect(runner.exit()).resolves.toBeUndefined();

    expect(killZoteroByProfileMock).not.toHaveBeenCalled();
    expect(remote.disconnect).toHaveBeenCalledOnce();
  });

  it("succeeds without profile fallback when graceful quit fails but the pid is gone", async () => {
    const { remote, runner } = await startVerifiedRunner();
    let alive = true;
    mockPidProbe(() => alive);
    remote.requestGracefulQuit.mockImplementationOnce(async () => {
      alive = false;
      throw new Error("connection dropped on exit");
    });

    await expect(runner.exit()).resolves.toBeUndefined();

    expect(killZoteroByProfileMock).not.toHaveBeenCalled();
    expect(remote.disconnect).toHaveBeenCalledOnce();
  });

  it("rejects after all close fallbacks fail", async () => {
    vi.useFakeTimers();
    const { profilePath, remote, runner } = await startVerifiedRunner();
    mockPidProbe(() => true);
    killZoteroByProfileMock.mockImplementation(() => {});

    const closing = runner.exit();
    const outcome = closing.then(
      () => undefined,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(25_000);
    const error = await outcome;

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(`waiting for process ${FAKE_ZOTERO_PID} to exit`);
    expect(killZoteroByProfileMock).toHaveBeenCalledWith(profilePath);
    expect(remote.disconnect).toHaveBeenCalledOnce();
    expect(runner.exit()).toBe(closing);
  });

  it("resolves a best-effort close before startup verification and blocks restart", async () => {
    const { runner, remote } = createRunner(join(root, "profile"));

    const closing = runner.exit();
    expect(runner.exit()).toBe(closing);
    await expect(closing).resolves.toBeUndefined();
    expect(remote.disconnect).toHaveBeenCalledOnce();
    expect(remote.requestGracefulQuit).not.toHaveBeenCalled();
    expect(killZoteroByProfileMock).not.toHaveBeenCalled();

    await expect(runner.run()).rejects.toThrow("cannot be restarted after exit()");
  });

  it("aborts an in-flight startup when exit() is called, kills the launcher, and skips profile fallback", async () => {
    const profilePath = join(root, "profile");
    const { runner, remote } = createRunner(profilePath);
    skipProfileSetup(runner);
    let child: FakeChild | undefined;
    spawnMock.mockImplementationOnce(() => {
      child = queueChildEvent("spawn");
      return child as unknown as ChildProcessWithoutNullStreams;
    });
    let closing: Promise<void> | undefined;
    remote.connect.mockImplementationOnce(
      async (_port: number, shouldAbort: () => boolean) => {
        closing = runner.exit();
        await closing;
        expect(shouldAbort()).toBe(true);
        throw new Error("Zotero startup aborted");
      },
    );

    await expect(runner.run()).rejects.toThrow("startup aborted");
    if (!closing || !child)
      throw new Error("exit() was not called during startup");

    await expect(closing).resolves.toBeUndefined();
    expect(child.kill).toHaveBeenCalled();
    expect(remote.requestGracefulQuit).not.toHaveBeenCalled();
    expect(killZoteroByProfileMock).not.toHaveBeenCalled();
    expect(remote.disconnect).toHaveBeenCalledTimes(2);
    expect(runner.pid).toBeUndefined();
  });

  it("aborts between profile setup and launch when exit() is called mid-setup", async () => {
    const profilePath = join(root, "profile");
    const { runner, remote } = createRunner(profilePath);
    let closing: Promise<void> | undefined;
    (runner as unknown as { setupProfile: () => Promise<void> }).setupProfile
      = vi.fn().mockImplementation(async () => {
        closing = runner.exit();
        await closing;
      });

    await expect(runner.run()).rejects.toThrow("Zotero startup aborted");
    if (!closing)
      throw new Error("exit() was not called during setup");

    await expect(closing).resolves.toBeUndefined();
    expect(spawnMock).not.toHaveBeenCalled();
    expect(remote.disconnect).toHaveBeenCalledTimes(2);
    expect(killZoteroByProfileMock).not.toHaveBeenCalled();
  });

  it("does not signal or wait when the verified pid is already dead", async () => {
    const { remote, runner } = await startVerifiedRunner();
    mockPidProbe(() => false);

    await expect(runner.exit()).resolves.toBeUndefined();

    expect(remote.requestGracefulQuit).not.toHaveBeenCalled();
    expect(remote.disconnect).toHaveBeenCalledOnce();
    expect(killZoteroByProfileMock).not.toHaveBeenCalled();
  });
});

describe("zoteroRunner.waitForExit", () => {
  it("rejects before a Zotero pid has been verified", async () => {
    const { runner } = createRunner(join(root, "profile"));

    await expect(runner.waitForExit()).rejects.toThrow(
      "before Zotero startup has been verified",
    );
  });

  it("resolves when the verified pid disappears", async () => {
    vi.useFakeTimers();
    const { runner } = await startVerifiedRunner();
    let alive = true;
    const kill = mockPidProbe(() => alive);

    const waiting = runner.waitForExit();
    const outcome = waiting.then(() => "exited");

    expect(kill).toHaveBeenCalledWith(FAKE_ZOTERO_PID, 0);
    alive = false;
    await vi.advanceTimersByTimeAsync(250);

    await expect(outcome).resolves.toBe("exited");
  });
});
