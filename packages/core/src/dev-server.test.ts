import type { DevServerContext } from "./types.js";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDevServer } from "./dev-server.js";

const mocks = vi.hoisted(() => ({
  runner: {
    run: vi.fn(),
    close: vi.fn(),
    waitForExit: vi.fn(),
    reloadAllPlugins: vi.fn(),
  },
  builder: {
    run: vi.fn(),
    rebuild: vi.fn(),
    dispose: vi.fn(),
  },
  watcher: {
    close: vi.fn(),
  },
  logger: {
    info: vi.fn(),
    tip: vi.fn(),
    clear: vi.fn(),
    ready: vi.fn(),
    error: vi.fn(),
  },
  createBuilder: vi.fn(),
  watch: vi.fn(),
}));

vi.mock("@zotero-plugin/zotero-runner", () => {
  class MockZoteroRunner {
    binaryInfo = { version: "7.0.0", channel: "release" };
    run = mocks.runner.run;
    close = mocks.runner.close;
    waitForExit = mocks.runner.waitForExit;
    reloadAllPlugins = mocks.runner.reloadAllPlugins;
  }

  return { ZoteroRunner: MockZoteroRunner };
});

vi.mock("./builder/index.js", () => ({
  createBuilder: mocks.createBuilder,
}));

vi.mock("./watcher.js", () => ({
  watch: mocks.watch,
}));

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createContext(prebuild = false): DevServerContext {
  return {
    config: {
      id: "test-plugin",
      dist: ".scaffold/build",
      source: ["src"],
      watchIgnore: [],
      devServer: {
        devtools: true,
        debugWindow: false,
        debugLog: false,
        debugLogDir: ".scaffold/logs",
        startArgs: [],
        prefs: {},
        createProfileIfMissing: true,
        asProxy: false,
        prebuild,
      },
    },
    hooks: {
      callHook: vi.fn().mockResolvedValue(undefined),
    },
    logger: mocks.logger,
  } as unknown as DevServerContext;
}

describe("createDevServer", () => {
  let originalExitCode: typeof process.exitCode;

  beforeEach(() => {
    vi.resetAllMocks();
    originalExitCode = process.exitCode;
    process.exitCode = undefined;

    mocks.createBuilder.mockResolvedValue(mocks.builder);
    mocks.builder.run.mockResolvedValue(undefined);
    mocks.builder.rebuild.mockResolvedValue(undefined);
    mocks.builder.dispose.mockResolvedValue(undefined);

    mocks.watch.mockReturnValue(mocks.watcher);
    mocks.watcher.close.mockResolvedValue(undefined);

    mocks.runner.run.mockResolvedValue(undefined);
    mocks.runner.close.mockResolvedValue(undefined);
    mocks.runner.reloadAllPlugins.mockResolvedValue(undefined);
    mocks.runner.waitForExit.mockReturnValue(new Promise<void>(() => {}));
  });

  afterEach(() => {
    process.exitCode = originalExitCode;
  });

  describe("dispose()", () => {
    it("should settle the run and rethrow the first rejection when a component fails", async () => {
      const server = await createDevServer(createContext());
      const runPromise = server.run();
      await vi.waitFor(() => expect(mocks.watch).toHaveBeenCalledTimes(1));

      const runnerError = new Error("runner close failed");
      const watcherError = new Error("watcher close failed");
      const builderError = new Error("builder dispose failed");
      mocks.runner.close.mockRejectedValue(runnerError);
      mocks.watcher.close.mockRejectedValue(watcherError);
      mocks.builder.dispose.mockRejectedValue(builderError);

      const disposePromise = server.dispose();
      await expect(disposePromise).rejects.toBe(runnerError);
      await expect(runPromise).resolves.toBeUndefined();

      expect(mocks.runner.close).toHaveBeenCalledTimes(1);
      expect(mocks.watcher.close).toHaveBeenCalledTimes(1);
      expect(mocks.builder.dispose).toHaveBeenCalledTimes(1);
      expect(mocks.logger.error).toHaveBeenCalledTimes(3);
      expect(mocks.logger.error).toHaveBeenCalledWith(runnerError);
      expect(mocks.logger.error).toHaveBeenCalledWith(watcherError);
      expect(mocks.logger.error).toHaveBeenCalledWith(builderError);
      expect(process.exitCode).toBe(1);
    });

    it("should settle the run when only the builder fails", async () => {
      const server = await createDevServer(createContext());
      const runPromise = server.run();
      await vi.waitFor(() => expect(mocks.watch).toHaveBeenCalledTimes(1));

      const builderError = new Error("builder dispose failed");
      mocks.builder.dispose.mockRejectedValue(builderError);

      await expect(server.dispose()).rejects.toBe(builderError);
      await expect(runPromise).resolves.toBeUndefined();
      expect(process.exitCode).toBe(1);
    });

    it("should be idempotent and return the same promise for concurrent calls", async () => {
      const server = await createDevServer(createContext());

      const first = server.dispose();
      const second = server.dispose();
      expect(second).toBe(first);
      await first;

      expect(server.dispose()).toBe(first);
      expect(mocks.runner.close).toHaveBeenCalledTimes(1);
      expect(mocks.builder.dispose).toHaveBeenCalledTimes(1);
      expect(process.exitCode).toBeUndefined();
    });
  });

  describe("waitForExit()", () => {
    it("should dispose and log when Zotero terminates", async () => {
      const exit = deferred();
      mocks.runner.waitForExit.mockReturnValue(exit.promise);
      const server = await createDevServer(createContext());
      const runPromise = server.run();
      await vi.waitFor(() => expect(mocks.runner.waitForExit).toHaveBeenCalledTimes(1));

      exit.resolve();
      await expect(runPromise).resolves.toBeUndefined();

      expect(mocks.logger.info).toHaveBeenCalledWith("Zotero terminated.");
      expect(mocks.runner.close).toHaveBeenCalledTimes(1);
      expect(mocks.watcher.close).toHaveBeenCalledTimes(1);
      expect(mocks.builder.dispose).toHaveBeenCalledTimes(1);
      expect(process.exitCode).toBeUndefined();
    });

    it("should set a non-zero exit code and dispose when waiting for exit fails", async () => {
      const exit = deferred();
      mocks.runner.waitForExit.mockReturnValue(exit.promise);
      const server = await createDevServer(createContext());
      const runPromise = server.run();
      await vi.waitFor(() => expect(mocks.runner.waitForExit).toHaveBeenCalledTimes(1));

      const error = new Error("Zotero crashed");
      exit.reject(error);
      await expect(runPromise).resolves.toBeUndefined();

      expect(process.exitCode).toBe(1);
      expect(mocks.logger.error).toHaveBeenCalledWith(error);
      expect(mocks.runner.close).toHaveBeenCalledTimes(1);
      expect(mocks.watcher.close).toHaveBeenCalledTimes(1);
      expect(mocks.builder.dispose).toHaveBeenCalledTimes(1);
    });

    it("should set a non-zero exit code and dispose when cleanup fails", async () => {
      const exit = deferred();
      mocks.runner.waitForExit.mockReturnValue(exit.promise);
      const server = await createDevServer(createContext());
      const runPromise = server.run();
      await vi.waitFor(() => expect(mocks.runner.waitForExit).toHaveBeenCalledTimes(1));

      const error = new Error("builder dispose failed");
      mocks.builder.dispose.mockRejectedValue(error);
      exit.resolve();
      await expect(runPromise).resolves.toBeUndefined();

      expect(process.exitCode).toBe(1);
      expect(mocks.logger.error).toHaveBeenCalledWith(error);
      expect(mocks.runner.close).toHaveBeenCalledTimes(1);
      expect(mocks.watcher.close).toHaveBeenCalledTimes(1);
      expect(mocks.builder.dispose).toHaveBeenCalledTimes(1);
    });
  });

  describe("run() dispose guards", () => {
    it("should not call runner.run when dispose is requested during prebuild", async () => {
      const prebuild = deferred();
      mocks.builder.run.mockReturnValue(prebuild.promise);
      const server = await createDevServer(createContext(true));
      const runPromise = server.run();
      await vi.waitFor(() => expect(mocks.builder.run).toHaveBeenCalledTimes(1));

      const disposePromise = server.dispose();
      prebuild.resolve();

      await expect(disposePromise).resolves.toBeUndefined();
      await expect(runPromise).resolves.toBeUndefined();
      expect(mocks.runner.run).not.toHaveBeenCalled();
      expect(mocks.runner.waitForExit).not.toHaveBeenCalled();
      expect(mocks.watch).not.toHaveBeenCalled();
    });

    it("should not start the watcher when dispose is requested during runner.run", async () => {
      const starting = deferred();
      mocks.runner.run.mockReturnValue(starting.promise);
      const server = await createDevServer(createContext());
      const runPromise = server.run();
      await vi.waitFor(() => expect(mocks.runner.run).toHaveBeenCalledTimes(1));

      const disposePromise = server.dispose();
      starting.resolve();

      await expect(disposePromise).resolves.toBeUndefined();
      await expect(runPromise).resolves.toBeUndefined();
      expect(mocks.runner.close).toHaveBeenCalledTimes(1);
      expect(mocks.runner.waitForExit).not.toHaveBeenCalled();
      expect(mocks.watch).not.toHaveBeenCalled();
    });
  });
});
