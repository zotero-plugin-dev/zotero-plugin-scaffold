import type { TestContext } from "./types.js";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TestHttpReporter } from "./http-reporter.js";
import { createTester } from "./index.js";
import { TestBundler } from "./test-bundler.js";

type MockFunction = ReturnType<typeof vi.fn>;

interface MockRunner {
  run: MockFunction;
  close: MockFunction;
  waitForExit: MockFunction;
  reloadAllPlugins: MockFunction;
  reloadTemporaryPluginBySourceDir: MockFunction;
}

const mocks = vi.hoisted(() => ({
  runnerInstances: [] as MockRunner[],
  builder: {
    run: vi.fn().mockResolvedValue(undefined),
    rebuild: vi.fn().mockResolvedValue(undefined),
    dispose: vi.fn().mockResolvedValue(undefined),
  },
  createBuilder: vi.fn(),
  watcher: {
    close: vi.fn().mockResolvedValue(undefined),
  },
  watch: vi.fn(),
  findFreeTcpPort: vi.fn(),
  logger: {
    error: vi.fn(),
    fail: vi.fn(),
    info: vi.fn(),
    log: vi.fn(),
    newLine: vi.fn(),
    success: vi.fn(),
    tip: vi.fn(),
  },
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    mkdir: vi.fn().mockResolvedValue(undefined),
    rm: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock("@zotero-plugin/core", () => ({
  createBuilder: mocks.createBuilder,
  watch: mocks.watch,
}));

vi.mock("@zotero-plugin/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@zotero-plugin/utils")>();
  return {
    ...actual,
    logger: mocks.logger,
  };
});

vi.mock("@zotero-plugin/zotero-runner", () => ({
  findFreeTcpPort: mocks.findFreeTcpPort,
  ZoteroRunner: class {
    run: MockFunction;
    close: MockFunction;
    waitForExit: MockFunction;
    reloadAllPlugins: MockFunction;
    reloadTemporaryPluginBySourceDir: MockFunction;

    constructor() {
      this.run = vi.fn().mockResolvedValue(undefined);
      this.close = vi.fn().mockResolvedValue(undefined);
      this.waitForExit = vi.fn().mockReturnValue(new Promise<void>(() => {}));
      this.reloadAllPlugins = vi.fn().mockResolvedValue(undefined);
      this.reloadTemporaryPluginBySourceDir = vi.fn().mockResolvedValue(undefined);
      mocks.runnerInstances.push(this);
    }
  },
}));

let spies: ReturnType<typeof installSpies>;

function installSpies() {
  return {
    reporterStart: vi.spyOn(TestHttpReporter.prototype, "start").mockImplementation(function (this: TestHttpReporter) {
      return Promise.resolve(this);
    }),
    reporterStop: vi.spyOn(TestHttpReporter.prototype, "stop").mockImplementation(() => {}),
    bundlerGenerate: vi.spyOn(TestBundler.prototype, "generate").mockResolvedValue(undefined),
    bundlerDispose: vi.spyOn(TestBundler.prototype, "dispose").mockResolvedValue(undefined),
  };
}

function createContext(watch: boolean): {
  ctx: TestContext;
  callHook: MockFunction;
} {
  const callHook = vi.fn().mockResolvedValue(undefined);
  const ctx = {
    logger: {
      error: vi.fn(),
      info: vi.fn(),
    },
    hooks: {
      callHook,
    },
    config: {
      id: "test@example.com",
      source: ["src"],
      dist: ".scaffold/build",
      watchIgnore: [],
      test: {
        devtools: false,
        startArgs: [],
        prefs: {},
        entries: ["test"],
        headless: false,
        watch,
      },
    },
  } as unknown as TestContext;
  return { ctx, callHook };
}

async function createHarness(watch = true) {
  const { ctx, callHook } = createContext(watch);
  const tester = await createTester(ctx);
  const runner = mocks.runnerInstances.at(-1);
  const reporter = spies.reporterStart.mock.instances.at(-1) as TestHttpReporter | undefined;
  if (!runner || !reporter)
    throw new Error("Tester test harness did not initialize its dependencies.");
  return {
    ctx,
    callHook,
    tester,
    runner,
    reporter,
  };
}

async function emitCompletedRun(
  reporter: TestHttpReporter,
  passed: number,
  failed: number,
): Promise<void> {
  await reporter.onData({
    type: "start",
    data: { indents: 0 },
  });
  await reporter.onData({
    type: "end",
    data: {
      title: "",
      indents: 0,
      passed,
      failed,
      aborted: 0,
    },
  });
}

async function waitForWatcher(): Promise<void> {
  await vi.waitFor(() => expect(mocks.watch).toHaveBeenCalledOnce());
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.runnerInstances.length = 0;
  mocks.builder.run.mockReset().mockResolvedValue(undefined);
  mocks.builder.rebuild.mockReset().mockResolvedValue(undefined);
  mocks.builder.dispose.mockReset().mockResolvedValue(undefined);
  mocks.createBuilder.mockReset().mockResolvedValue(mocks.builder);
  mocks.watcher.close.mockReset().mockResolvedValue(undefined);
  mocks.watch.mockReset().mockReturnValue(mocks.watcher);
  mocks.findFreeTcpPort.mockReset().mockResolvedValue(23456);
  process.exitCode = undefined;
  spies = installSpies();
});

afterEach(() => {
  spies.reporterStart.mockRestore();
  spies.reporterStop.mockRestore();
  spies.bundlerGenerate.mockRestore();
  spies.bundlerDispose.mockRestore();
  process.exitCode = undefined;
});

describe("createTester", () => {
  it("does not set the exit code after a complete successful run", async () => {
    const { tester, reporter, callHook } = await createHarness();
    callHook.mockImplementation(async (name) => {
      if (name === "test:run")
        await emitCompletedRun(reporter, 1, 0);
    });

    const running = tester.run();
    await waitForWatcher();
    expect(reporter.complete).toBe(true);

    await tester.dispose();
    await running;

    expect(process.exitCode).toBeUndefined();
  });

  it("sets a failing exit code when the run never ends", async () => {
    const { tester, reporter, callHook } = await createHarness();
    callHook.mockImplementation(async (name) => {
      if (name === "test:run") {
        await reporter.onData({
          type: "start",
          data: { indents: 0 },
        });
      }
    });

    const running = tester.run();
    await waitForWatcher();
    expect(reporter.complete).toBe(false);

    await tester.dispose();
    await running;

    expect(process.exitCode).toBe(1);
  });

  it("sets a failing exit code when tests fail", async () => {
    const { tester, reporter, callHook } = await createHarness();
    callHook.mockImplementation(async (name) => {
      if (name === "test:run")
        await emitCompletedRun(reporter, 1, 1);
    });

    const running = tester.run();
    await waitForWatcher();

    await tester.dispose();
    await running;

    expect(process.exitCode).toBe(1);
  });

  it("sets a failing exit code when the run completes without passing tests", async () => {
    const { tester, reporter, callHook } = await createHarness();
    callHook.mockImplementation(async (name) => {
      if (name === "test:run")
        await emitCompletedRun(reporter, 0, 0);
    });

    const running = tester.run();
    await waitForWatcher();

    await tester.dispose();
    await running;

    expect(process.exitCode).toBe(1);
  });

  it("finishes the run and rethrows when Zotero close rejects", async () => {
    const { tester, reporter, callHook, runner, ctx } = await createHarness();
    const closeError = new Error("close failed");
    runner.close.mockRejectedValueOnce(closeError);
    callHook.mockImplementation(async (name) => {
      if (name === "test:run")
        await emitCompletedRun(reporter, 1, 0);
    });

    const running = tester.run();
    await waitForWatcher();
    const disposal = tester.dispose();

    await expect(disposal).rejects.toBe(closeError);
    await expect(running).resolves.toBeUndefined();

    expect(process.exitCode).toBe(1);
    expect(ctx.logger.error).toHaveBeenCalledWith(closeError);
    expect(spies.reporterStop).toHaveBeenCalledOnce();
    expect(runner.close).toHaveBeenCalledOnce();
    expect(mocks.watcher.close).toHaveBeenCalledOnce();
    expect(spies.bundlerDispose).toHaveBeenCalledOnce();
    expect(mocks.builder.dispose).toHaveBeenCalledOnce();
    expect(spies.reporterStop.mock.invocationCallOrder[0])
      .toBeLessThan(runner.close.mock.invocationCallOrder[0]);
  });

  it("logs every cleanup failure and rethrows the first", async () => {
    const { tester, runner, ctx } = await createHarness(false);
    const closeError = new Error("close failed");
    const bundlerError = new Error("bundler failed");
    runner.close.mockRejectedValueOnce(closeError);
    spies.bundlerDispose.mockRejectedValueOnce(bundlerError);

    const disposal = tester.dispose();

    await expect(disposal).rejects.toBe(closeError);
    expect(ctx.logger.error).toHaveBeenNthCalledWith(1, closeError);
    expect(ctx.logger.error).toHaveBeenNthCalledWith(2, bundlerError);
  });

  it("returns the same promise for repeated dispose calls", async () => {
    const { tester, runner } = await createHarness(false);
    let releaseBuilder!: () => void;
    mocks.builder.dispose.mockImplementationOnce(() => new Promise<void>((resolve) => {
      releaseBuilder = resolve;
    }));

    const first = tester.dispose();
    const second = tester.dispose();

    expect(second).toBe(first);
    expect(spies.reporterStop).toHaveBeenCalledOnce();
    expect(runner.close).toHaveBeenCalledOnce();
    expect(spies.bundlerDispose).toHaveBeenCalledOnce();
    expect(mocks.builder.dispose).toHaveBeenCalledOnce();

    releaseBuilder();
    await first;
  });

  it("skips test:run when disposal starts before the hook", async () => {
    const { tester, runner, ctx, callHook } = await createHarness(false);
    let disposal!: Promise<void>;
    runner.run.mockImplementationOnce(async () => {
      disposal = tester.dispose();
    });

    await tester.run();
    await disposal;

    expect(callHook).not.toHaveBeenCalledWith("test:run", ctx);
    expect(runner.close).toHaveBeenCalledOnce();
  });

  it("does not create a watcher when disposal starts during test:run", async () => {
    const { tester, reporter, runner, ctx, callHook } = await createHarness();
    await emitCompletedRun(reporter, 1, 0);
    let releaseHook!: () => void;
    const hookPending = new Promise<void>((resolve) => {
      releaseHook = resolve;
    });
    callHook.mockImplementation(async (name) => {
      if (name === "test:run")
        await hookPending;
    });

    const running = tester.run();
    await vi.waitFor(() => expect(callHook).toHaveBeenCalledWith("test:run", ctx));
    const disposal = tester.dispose();
    releaseHook();

    await disposal;
    await running;

    expect(mocks.watch).not.toHaveBeenCalled();
    expect(runner.close).toHaveBeenCalledOnce();
  });

  it("disposes after the verified Zotero process exits", async () => {
    const { tester, reporter, runner, ctx } = await createHarness();
    await emitCompletedRun(reporter, 1, 0);
    let resolveExit!: () => void;
    runner.waitForExit.mockReturnValueOnce(new Promise<void>((resolve) => {
      resolveExit = resolve;
    }));

    const running = tester.run();
    await waitForWatcher();
    expect(runner.waitForExit).toHaveBeenCalledOnce();
    expect(runner.close).not.toHaveBeenCalled();

    resolveExit();
    await running;

    expect(ctx.logger.info).toHaveBeenCalledWith("Zotero terminated.");
    expect(runner.close).toHaveBeenCalledOnce();
    expect(process.exitCode).toBeUndefined();
  });

  it("fails and disposes when waiting for Zotero exit rejects", async () => {
    const { tester, reporter, runner, ctx } = await createHarness(false);
    await emitCompletedRun(reporter, 1, 0);
    const waitError = new Error("pid probe failed");
    runner.waitForExit.mockRejectedValueOnce(waitError);

    await expect(tester.run()).resolves.toBeUndefined();

    expect(process.exitCode).toBe(1);
    expect(ctx.logger.error).toHaveBeenCalledWith(waitError);
    expect(ctx.logger.info).not.toHaveBeenCalledWith("Zotero terminated.");
    expect(runner.close).toHaveBeenCalledOnce();
  });

  it("sets a failing exit code when Zotero exits before tests complete", async () => {
    const { tester, runner } = await createHarness();
    let resolveExit!: () => void;
    runner.waitForExit.mockReturnValueOnce(new Promise<void>((resolve) => {
      resolveExit = resolve;
    }));

    const running = tester.run();
    await waitForWatcher();
    resolveExit();
    await running;

    expect(process.exitCode).toBe(1);
    expect(runner.close).toHaveBeenCalledOnce();
  });
});
