import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZoteroRunner } from "./zotero-runner.js";
import { RUN_MONITOR_PLUGIN_ID } from "./zotero/run-monitor.js";

const {
  findFreeTcpPortMock,
  findZoteroBinaryMock,
  spawnMock,
} = vi.hoisted(() => ({
  findFreeTcpPortMock: vi.fn(),
  findZoteroBinaryMock: vi.fn(),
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
  installTemporaryAddon: ReturnType<typeof vi.fn>;
  reloadAddon: ReturnType<typeof vi.fn>;
}

let root: string;

function mockPidProbe(isRunning: (pid: number) => boolean) {
  return vi.spyOn(process, "kill").mockImplementation(((pid: number) => {
    if (isRunning(pid))
      return true;
    const error = new Error("no such process") as NodeJS.ErrnoException;
    error.code = "ESRCH";
    throw error;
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

function acknowledgeRun(monitorDir: string, pid = FAKE_ZOTERO_PID): void {
  const runDir = dirname(monitorDir);
  const request = JSON.parse(
    readFileSync(join(runDir, "request.json"), "utf8"),
  ) as { token: string };
  writeFileSync(
    join(runDir, "instance.json"),
    JSON.stringify({
      token: request.token,
      pid,
      time: Date.now(),
    }),
  );
}

function installAcknowledgingMonitor(remote: MockRemote): void {
  remote.installTemporaryAddon.mockImplementation(async (monitorDir: string) => {
    acknowledgeRun(monitorDir);
    return {
      addon: { id: RUN_MONITOR_PLUGIN_ID },
    };
  });
}

async function startVerifiedRunner() {
  const profilePath = join(root, "profile");
  const { runner, remote } = createRunner(profilePath);
  skipProfileSetup(runner);
  installAcknowledgingMonitor(remote);
  spawnMock.mockImplementationOnce(() => queueChildEvent("spawn") as unknown as ChildProcessWithoutNullStreams);

  await runner.run();

  return {
    profilePath,
    remote,
    runDir: `${profilePath}.scaffold-run`,
    runner,
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "zps-runner-lifecycle-"));
  findFreeTcpPortMock.mockResolvedValue(45678);
  spawnMock.mockReset();
  findZoteroBinaryMock.mockReset();
  findFreeTcpPortMock.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe("zoteroRunner verified startup", () => {
  it("rejects on spawn error, disconnects, and releases the run lock", async () => {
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
    expect(existsSync(`${profilePath}.scaffold-run`)).toBe(false);
  });

  it("installs the monitor with the run environment and records the acknowledged pid", async () => {
    const profilePath = join(root, "profile");
    const { runner, remote } = createRunner(profilePath);
    installAcknowledgingMonitor(remote);
    spawnMock.mockImplementationOnce(
      () => queueChildEvent("spawn") as unknown as ChildProcessWithoutNullStreams,
    );

    await runner.run();

    const runDir = `${profilePath}.scaffold-run`;
    const owner = JSON.parse(
      readFileSync(join(runDir, "owner.json"), "utf8"),
    ) as { token: string; pid: number };
    const spawnOptions = spawnMock.mock.calls[0]?.[2] as {
      env: Record<string, string | undefined>;
    };

    expect(owner.pid).toBe(process.pid);
    expect(spawnOptions.env.SCAFFOLD_RUN_DIR).toBe(runDir);
    expect(spawnOptions.env.SCAFFOLD_RUN_TOKEN).toBe(owner.token);
    expect(JSON.parse(
      readFileSync(join(runDir, "request.json"), "utf8"),
    )).toEqual({
      token: owner.token,
      profile: profilePath,
    });
    expect(remote.installTemporaryAddon).toHaveBeenCalledWith(
      join(runDir, "monitor"),
    );
    expect(existsSync(join(runDir, "monitor", "manifest.json"))).toBe(true);
    expect(existsSync(join(runDir, "monitor", "bootstrap.js"))).toBe(true);
    expect(runner.pid).toBe(FAKE_ZOTERO_PID);
  });

  it("fails and cleans up when the instance token does not match", async () => {
    const profilePath = join(root, "profile");
    const { runner, remote } = createRunner(profilePath);
    skipProfileSetup(runner);
    remote.installTemporaryAddon.mockImplementation(async (monitorDir: string) => {
      const runDir = dirname(monitorDir);
      writeFileSync(
        join(runDir, "instance.json"),
        JSON.stringify({ token: "wrong-token", pid: FAKE_ZOTERO_PID }),
      );
    });
    spawnMock.mockImplementationOnce(() => queueChildEvent("spawn") as unknown as ChildProcessWithoutNullStreams);

    await expect(runner.run()).rejects.toThrow("mismatched token");

    expect(runner.pid).toBeUndefined();
    expect(remote.disconnect).toHaveBeenCalledOnce();
    expect(existsSync(`${profilePath}.scaffold-run`)).toBe(false);
  });

  it("fails and cleans up when the instance acknowledgement times out", async () => {
    vi.useFakeTimers();
    const profilePath = join(root, "profile");
    const { runner, remote } = createRunner(profilePath);
    skipProfileSetup(runner);
    remote.installTemporaryAddon.mockResolvedValue(undefined);
    spawnMock.mockImplementationOnce(() => queueChildEvent("spawn") as unknown as ChildProcessWithoutNullStreams);

    const run = runner.run();
    const outcome = run.then(
      () => undefined,
      (error: unknown) => error,
    );

    await vi.advanceTimersByTimeAsync(20_000);
    const error = await outcome;

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(
      "Timed out after 20000ms waiting for the Zotero run monitor",
    );
    expect(runner.pid).toBeUndefined();
    expect(remote.disconnect).toHaveBeenCalledOnce();
    expect(existsSync(`${profilePath}.scaffold-run`)).toBe(false);
  });
});

describe("zoteroRunner.close", () => {
  it("writes the quit request, rings the monitor doorbell, and releases the lock", async () => {
    const { profilePath, remote, runDir, runner } = await startVerifiedRunner();
    const owner = JSON.parse(
      readFileSync(join(runDir, "owner.json"), "utf8"),
    ) as { token: string };
    let alive = true;
    mockPidProbe(() => alive);
    remote.reloadAddon.mockImplementation(async (pluginId: string) => {
      expect(pluginId).toBe(RUN_MONITOR_PLUGIN_ID);
      const request = JSON.parse(
        readFileSync(join(runDir, "request.json"), "utf8"),
      );
      expect(request).toEqual({
        quit: FAKE_ZOTERO_PID,
        token: owner.token,
        profile: profilePath,
      });
      alive = false;
    });

    const closing = runner.close();

    expect(runner.close()).toBe(closing);
    expect(runner.exit()).toBe(closing);
    await closing;

    expect(remote.reloadAddon).toHaveBeenCalledOnce();
    expect(remote.disconnect).toHaveBeenCalledOnce();
    expect(existsSync(runDir)).toBe(false);
    expect(runner.close()).toBe(closing);
    await expect(runner.close()).resolves.toBeUndefined();
  });

  it("times out, reports pid and lock handling, and retains the lock", async () => {
    vi.useFakeTimers();
    const { remote, runDir, runner } = await startVerifiedRunner();
    mockPidProbe(() => true);
    remote.reloadAddon.mockResolvedValue(undefined);

    const closing = runner.close();
    const outcome = closing.then(
      () => undefined,
      (error: unknown) => error,
    );

    await vi.advanceTimersByTimeAsync(15_000);
    const error = await outcome;

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(`Zotero process ${FAKE_ZOTERO_PID}`);
    expect((error as Error).message).toContain(runDir);
    expect((error as Error).message).toContain("run lock was retained");
    expect(existsSync(runDir)).toBe(true);
    expect(runner.close()).toBe(closing);
  });

  it("rejects plugin reloads while closing and after it is closed", async () => {
    const { remote, runDir, runner } = await startVerifiedRunner();
    let alive = true;
    mockPidProbe(() => alive);
    let releaseDoorbell!: () => void;
    remote.reloadAddon.mockImplementationOnce(() => new Promise<void>((resolve) => {
      releaseDoorbell = resolve;
    }));

    const closing = runner.close();

    await expect(runner.reloadTemporaryPluginById("plugin-id"))
      .rejects
      .toThrow("ZoteroRunner is closing");
    await expect(runner.reloadTemporaryPluginBySourceDir("./plugin"))
      .rejects
      .toThrow("ZoteroRunner is closing");
    await expect(runner.reloadAllPlugins())
      .rejects
      .toThrow("ZoteroRunner is closing");

    alive = false;
    releaseDoorbell();
    await closing;

    await expect(runner.reloadTemporaryPluginById("plugin-id"))
      .rejects
      .toThrow("ZoteroRunner is closed");
    expect(existsSync(runDir)).toBe(false);
  });

  it("resolves a best-effort close before startup verification and blocks restart", async () => {
    const { runner, remote } = createRunner(join(root, "profile"));

    const closing = runner.close();
    expect(runner.close()).toBe(closing);
    await expect(closing).resolves.toBeUndefined();
    expect(remote.disconnect).toHaveBeenCalledOnce();

    await expect(runner.run()).rejects.toThrow("cannot be restarted after close()");
  });

  it("aborts an in-flight startup when close() is called, kills the launcher, and releases the lock", async () => {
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
        closing = runner.close();
        await closing;
        expect(shouldAbort()).toBe(true);
        throw new Error("Zotero startup aborted");
      },
    );

    await expect(runner.run()).rejects.toThrow("startup aborted");
    if (!closing || !child)
      throw new Error("close() was not called during startup");

    await expect(closing).resolves.toBeUndefined();
    expect(child.kill).toHaveBeenCalled();
    expect(remote.reloadAddon).not.toHaveBeenCalled();
    expect(remote.disconnect).toHaveBeenCalledTimes(2);
    expect(existsSync(`${profilePath}.scaffold-run`)).toBe(false);
    expect(runner.pid).toBeUndefined();
  });

  it("aborts between profile setup and launch when close() is called mid-setup", async () => {
    const profilePath = join(root, "profile");
    const { runner, remote } = createRunner(profilePath);
    let closing: Promise<void> | undefined;
    (runner as unknown as { setupProfile: () => Promise<void> }).setupProfile
      = vi.fn().mockImplementation(async () => {
        closing = runner.close();
        await closing;
      });

    await expect(runner.run()).rejects.toThrow("Zotero startup aborted");
    if (!closing)
      throw new Error("close() was not called during setup");

    await expect(closing).resolves.toBeUndefined();
    expect(spawnMock).not.toHaveBeenCalled();
    expect(remote.disconnect).toHaveBeenCalledTimes(2);
    expect(existsSync(`${profilePath}.scaffold-run`)).toBe(false);
  });

  it("releases the lock without the doorbell when the verified pid is already dead", async () => {
    const { remote, runDir, runner } = await startVerifiedRunner();
    mockPidProbe(() => false);

    await expect(runner.close()).resolves.toBeUndefined();

    expect(remote.reloadAddon).not.toHaveBeenCalled();
    expect(remote.disconnect).toHaveBeenCalledOnce();
    expect(existsSync(runDir)).toBe(false);
  });

  it("treats a failed doorbell as success once the verified pid has exited", async () => {
    const { remote, runDir, runner } = await startVerifiedRunner();
    mockPidProbe(() => false);
    remote.reloadAddon.mockRejectedValueOnce(new Error("RDP connection dropped"));

    await expect(runner.close()).resolves.toBeUndefined();

    expect(existsSync(runDir)).toBe(false);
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
