import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { ZoteroBinaryInfo } from "./zotero/binary-locator.js";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import process from "node:process";
import { logger, outputFile, outputJSON, readJSON } from "@zotero-plugin/utils";
import { PrefsManager } from "./prefs-manager.js";
import { findZoteroBinary, validateZoteroBinary, zoteroBinaryCandidates, zoteroNotFoundMessage } from "./zotero/binary-locator.js";
import { captureOutputToLogFiles } from "./zotero/log.js";
import { prefs as defaultPrefs } from "./zotero/preference.js";
import { findFreeTcpPort, RemoteFirefox } from "./zotero/remote-zotero.js";
import { acquireRunDir, isPidRunning, releaseRunDir, waitForPidExit } from "./zotero/run-identity.js";
import { RUN_MONITOR_PLUGIN_ID, writeRunMonitorPlugin } from "./zotero/run-monitor.js";

const RUN_MONITOR_ACK_TIMEOUT_MS = 20_000;
const RUN_MONITOR_ACK_POLL_INTERVAL_MS = 250;
const CLOSE_TIMEOUT_MS = 15_000;

interface RunInstanceReport {
  token?: unknown;
  pid?: unknown;
  time?: unknown;
}

interface RunRequest {
  quit?: number;
  token: string;
  profile: string;
}

function writeRunRequest(runDir: string, request: RunRequest): void {
  writeFileSync(
    join(runDir, "request.json"),
    `${JSON.stringify(request, null, 2)}\n`,
    "utf8",
  );
}

function waitForSpawn(child: ChildProcessWithoutNullStreams): Promise<void> {
  return new Promise((resolve, reject) => {
    function cleanup(): void {
      child.off("spawn", onSpawn);
      child.off("error", onError);
    }
    function onSpawn(): void {
      cleanup();
      resolve();
    }
    function onError(error: Error): void {
      cleanup();
      reject(error);
    }

    child.once("spawn", onSpawn);
    child.once("error", onError);
  });
}

async function waitForRunInstance(
  runDir: string,
  token: string,
  shouldAbort?: () => boolean,
): Promise<number> {
  const instancePath = join(runDir, "instance.json");
  const deadline = Date.now() + RUN_MONITOR_ACK_TIMEOUT_MS;

  while (true) {
    if (shouldAbort?.())
      throw new Error("Zotero startup aborted");

    let report: RunInstanceReport | undefined;
    try {
      report = JSON.parse(readFileSync(instancePath, "utf8")) as RunInstanceReport;
    }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && !(error instanceof SyntaxError))
        throw error;
    }

    if (report) {
      if (report.token !== token) {
        throw new Error(
          `Run monitor reported a mismatched token at ${instancePath}.`,
        );
      }
      if (
        typeof report.pid === "number"
        && Number.isInteger(report.pid)
        && report.pid > 0
      ) {
        return report.pid;
      }
    }

    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw new Error(
        `Timed out after ${RUN_MONITOR_ACK_TIMEOUT_MS}ms waiting for the Zotero run monitor at ${instancePath}.`,
      );
    }
    await new Promise(resolve =>
      setTimeout(resolve, Math.min(RUN_MONITOR_ACK_POLL_INTERVAL_MS, remainingMs)),
    );
  }
}

/** An entry of Zotero's extensions.json (the fields this runner touches). */
interface AddonInfo {
  id: string;
  active?: boolean;
  userDisabled?: boolean;
}

export interface ZoteroRunnerOptions {
  binary?: BinaryOptions;
  profile?: ProfileOptions;
  plugins?: PluginsOptions;
}

export interface ProfileOptions {
  /** The Zotero profile directory. */
  path?: string;
  /** The Zotero data directory. When omitted, `--dataDir` is not passed. */
  dataDir?: string;
  createIfMissing?: boolean;
  customPrefs?: Record<string, string | number | boolean>;
}

export interface BinaryOptions {
  /** An absolute path taken as is. When omitted, the installed Zotero is detected. */
  path?: string;
  /** Detection still happens when no `path` is given. Defaults to true. */
  autoDetect?: boolean;
  args?: string[];
  devtools?: boolean;
  /**
   * Open the Zotero Debug Output window on startup (appends `-ZoteroDebug`).
   *
   * @default false
   */
  debugWindow?: boolean;
  /**
   * Write Zotero stdout/stderr to timestamped log files, enabling
   * `-ZoteroDebugText`.
   *
   * @default false
   */
  debugLog?: boolean;
  /**
   * Directory for log files when `debugLog` is enabled. Defaults to `./logs`.
   */
  debugLogDir?: string;
}

export interface PluginsOptions {
  asProxy?: boolean;
  list: PluginInfo[];
}

export interface PluginInfo {
  id: string;
  /** Plugin source directory. Relative paths are resolved against the cwd at construction. */
  sourceDir: string;
}

interface InternalZoteroRunnerOptions {
  binary: Required<BinaryOptions>;
  profile: Required<ProfileOptions>;
  plugins: Required<PluginsOptions>;
}

/**
 * Manages one Zotero process: profile preparation, launch (optionally with
 * the remote debugger), proxy/temporary plugin installation, reloading and
 * shutdown.
 */
export class ZoteroRunner {
  private options: InternalZoteroRunnerOptions;
  private remoteFirefox = new RemoteFirefox();
  /** Installed temporary addon ids keyed by resolved source dir, as reported by RDP. */
  private pluginAddonIds = new Map<string, string>();
  /**
   * The spawned Zotero launcher, once `run()` has started it.
   *
   * On macOS the launcher exits after re-executing Zotero, so this child's
   * pid/exit events do not identify or bound the actual Zotero instance.
   */
  public process?: ChildProcessWithoutNullStreams;
  /** The verified Zotero process id reported by the runtime monitor. */
  public pid?: number;
  /** Which Zotero this runner will start, and what its install says about itself. */
  public readonly binaryInfo: ZoteroBinaryInfo;
  private runDir?: string;
  private runToken?: string;
  private monitorDir?: string;
  private closePromise?: Promise<void>;
  private closing = false;
  private closed = false;

  constructor(options: ZoteroRunnerOptions) {
    // Resolve every path once so internal uses (args, log capture, profile
    // checks, plugin maps) compare and pass around the same absolute paths.
    const profilePath = resolve(options.profile?.path?.trim() || "./.scaffold/profile");
    const rawDataDir = options.profile?.dataDir?.trim();
    const profileDataDir = rawDataDir
      ? resolve(rawDataDir)
      : "";

    let binaryInfo: ZoteroBinaryInfo;
    const explicitBinaryPath = options.binary?.path?.trim();
    if (explicitBinaryPath) {
      const resolvedBinaryPath = resolve(explicitBinaryPath);
      const info = validateZoteroBinary(resolvedBinaryPath);
      if (!info)
        throw new Error(zoteroNotFoundMessage([resolvedBinaryPath]));
      binaryInfo = info;
    }
    else if (options.binary?.autoDetect === false) {
      throw new Error("No Zotero binary path provided, and auto-detection is disabled.");
    }
    else {
      const found = findZoteroBinary();
      if (!found)
        throw new Error(zoteroNotFoundMessage(zoteroBinaryCandidates()));
      binaryInfo = found;
    }

    this.binaryInfo = binaryInfo;
    this.options = {
      binary: {
        path: binaryInfo.path,
        autoDetect: options.binary?.autoDetect ?? true,
        args: options.binary?.args ?? [],
        devtools: options.binary?.devtools ?? true,
        debugWindow: options.binary?.debugWindow ?? false,
        debugLog: options.binary?.debugLog ?? false,
        debugLogDir: resolve(options.binary?.debugLogDir?.trim() || "./logs"),
      },
      profile: {
        path: profilePath,
        dataDir: profileDataDir,
        createIfMissing: options.profile?.createIfMissing ?? true,
        customPrefs: options.profile?.customPrefs ?? {},
      },
      plugins: {
        asProxy: options.plugins?.asProxy ?? false,
        list: (options.plugins?.list ?? []).map(plugin => ({
          ...plugin,
          sourceDir: resolve(plugin.sourceDir),
        })),
      },
    };

    logger.debug(this.options);
  }

  async run(): Promise<void> {
    if (this.closing || this.closed)
      throw new Error("ZoteroRunner cannot be restarted after close().");

    const { runDir, token } = acquireRunDir(this.options.profile.path);
    this.runDir = runDir;
    this.runToken = token;
    this.monitorDir = join(runDir, "monitor");

    try {
      writeRunRequest(runDir, {
        token,
        profile: this.options.profile.path,
      });
      writeRunMonitorPlugin(this.monitorDir);

      // Get a Zotero profile with the custom Prefs set (a new or a cloned one)
      // Pre-install extensions as proxy if needed (and disable auto-reload if you do)
      await this.setupProfile();

      this.assertNotClosing("Zotero startup aborted");

      // Start Zotero process and connect to the Zotero instance on RDP
      await this.startZoteroInstance();

      this.assertNotClosing("Zotero startup aborted");
    }
    catch (error) {
      try {
        this.remoteFirefox.disconnect();
      }
      finally {
        releaseRunDir(runDir);
        this.runDir = undefined;
        this.runToken = undefined;
        this.monitorDir = undefined;
      }
      throw error;
    }

    // Install any extension if not in proxy mode
    if (!this.options.plugins.asProxy)
      await this.installTemporaryPlugins();
  }

  /**
   * Preparing the development environment
   *
   * When asProxy=true, generate a proxy file and replace prefs.
   *
   * @see https://www.zotero.org/support/dev/client_coding/plugin_development#setting_up_a_plugin_development_environment
   */
  private async setupProfile() {
    const { path, createIfMissing } = this.options.profile;

    // Ensure profile
    if (!existsSync(path)) {
      if (!createIfMissing)
        throw new Error("The 'profile.path' does not exist and 'createIfMissing' is false.");
      await this.createProfile(path);
    }

    // Setup prefs.js
    const prefsPath = join(path, "prefs.js");
    const prefsManager = new PrefsManager("user_pref");
    prefsManager.setPrefs(defaultPrefs);
    if (existsSync(prefsPath))
      await prefsManager.read(prefsPath);
    prefsManager.setPrefs(this.options.profile.customPrefs);
    prefsManager.setPrefs({
      "extensions.lastAppBuildId": null,
      "extensions.lastAppVersion": null,
    });
    await prefsManager.write(prefsPath);

    // Install plugins in proxy file mode
    if (this.options.plugins.asProxy) {
      await this.installProxyPlugins();
    }
  }

  private async createProfile(path: string) {
    logger.debug(`Creating profile at ${path}...`);
    await mkdir(path, { recursive: true });
  }

  private async startZoteroInstance() {
    const runDir = this.runDir;
    const token = this.runToken;
    const monitorDir = this.monitorDir;
    if (!runDir || !token || !monitorDir)
      throw new Error("ZoteroRunner run identity has not been acquired.");

    // Build args
    const args: string[] = ["--purgecaches", "-no-remote"];
    args.push("-profile", this.options.profile.path);
    if (this.options.profile.dataDir) {
      // '--dataDir' required absolute path
      args.push("--dataDir", this.options.profile.dataDir);
    }
    if (this.options.binary.devtools) {
      args.push("--jsdebugger");
    }
    // `-ZoteroDebug` (forceDebugLog=2) opens the Debug Output window when requested
    if (this.options.binary.debugWindow) {
      args.push("-ZoteroDebug");
    }
    // `-ZoteroDebugText` (forceDebugLog=1) makes `Zotero.debug()` / `dump()` output go to stdout.
    if (this.options.binary.debugLog) {
      args.push("-ZoteroDebugText");
    }
    args.push(...this.options.binary.args);

    // support for starting the remote debugger server
    const remotePort = await findFreeTcpPort();
    args.push("-start-debugger-server", String(remotePort));

    logger.debug(`Zotero start args: ${args}`);

    const env = {
      ...process.env,
      XPCOM_DEBUG_BREAK: "stack",
      NS_TRACE_MALLOC_DISABLE_STACKS: "1",
      SCAFFOLD_RUN_DIR: runDir,
      SCAFFOLD_RUN_TOKEN: token,
    };

    // Using `spawn` so we can stream logging as they come in, rather than
    // buffer them up until the end, which can easily hit the max buffer size.
    const child = spawn(this.options.binary.path, args, { env });
    this.process = child;

    let spawnFailed = false;
    child.on("error", (error) => {
      spawnFailed = true;
      logger.debug(`Zotero launcher error: ${error.message}`);
    });
    const spawnReady = waitForSpawn(child);

    if (this.options.binary.debugLog) {
      captureOutputToLogFiles(child, this.options.binary.debugLogDir);
    }
    else {
      // Always consume stdout/stderr (even when logging is off) to avoid
      // blocking Zotero on a full pipe buffer.
      child.stdout.on("data", () => {});
      child.stderr.on("data", () => {});
    }

    await spawnReady;
    logger.debug(`Zotero launcher spawned, pid: ${child.pid}`);

    logger.debug("Connecting to the remote Firefox debugger...");
    await this.remoteFirefox.connect(
      remotePort,
      () => spawnFailed || this.closing || this.closed,
    );
    logger.debug(`Connected to the remote Firefox debugger on port: ${remotePort}`);

    await this.remoteFirefox.installTemporaryAddon(monitorDir);
    const pid = await waitForRunInstance(
      runDir,
      token,
      () => this.closing || this.closed,
    );
    this.pid = pid;
    logger.debug(`Verified Zotero instance pid: ${pid}`);
  }

  private async installTemporaryPlugins() {
    // Install all the temporary addons.
    for (const { sourceDir } of this.options.plugins.list) {
      const addonId = await this.remoteFirefox
        .installTemporaryAddon(sourceDir)
        .then((installResult) => {
          return installResult.addon.id;
        });

      if (!addonId) {
        throw new Error("Unexpected missing addonId in the installAsTemporaryAddon result");
      }

      this.pluginAddonIds.set(sourceDir, addonId);
    }
  }

  private async installProxyPlugin(id: string, sourceDir: string) {
    // Create a proxy file
    const addonProxyFilePath = join(this.options.profile.path, `extensions/${id}`);

    await outputFile(addonProxyFilePath, sourceDir);
    logger.debug(
      [
        `Addon proxy file has been updated.`,
        `  File path: ${addonProxyFilePath}`,
        `  Addon path: ${sourceDir}`,
      ].join("\n"),
    );

    // Delete XPI file
    const addonXpiFilePath = join(this.options.profile.path, `extensions/${id}.xpi`);
    if (existsSync(addonXpiFilePath)) {
      await rm(addonXpiFilePath, { force: true });
      logger.debug(`XPI file found, removed.`);
    }

    // Force enable plugin in extensions.json
    const addonInfoFilePath = join(this.options.profile.path, "extensions.json");
    if (existsSync(addonInfoFilePath)) {
      const content = await readJSON<{ addons: AddonInfo[] }>(addonInfoFilePath);
      content.addons = content.addons.map((addon) => {
        if (addon.id === id && addon.active === false) {
          addon.active = true;
          addon.userDisabled = false;
          logger.debug(`Active plugin ${id} in extensions.json.`);
        }
        return addon;
      });
      await outputJSON(addonInfoFilePath, content);
    }
  }

  private async installProxyPlugins() {
    for (const { id, sourceDir } of this.options.plugins.list) {
      await this.installProxyPlugin(id, sourceDir);
    }
  }

  public async reloadTemporaryPluginById(id: string): Promise<void> {
    this.assertReloadAllowed();
    await this.remoteFirefox.reloadAddon(id);
  }

  public async reloadTemporaryPluginBySourceDir(sourceDir: string): Promise<{
    sourceDir: string;
    reloadError: unknown;
  }> {
    this.assertReloadAllowed();
    const resolvedSourceDir = resolve(sourceDir);
    const addonId = this.pluginAddonIds.get(resolvedSourceDir)
      ?? this.options.plugins.list.find(p => p.sourceDir === resolvedSourceDir)?.id;

    if (!addonId) {
      return {
        sourceDir,
        reloadError: new Error(
          "Extension not reloadable: "
          + `no addonId has been mapped to "${sourceDir}"`,
        ),
      };
    }

    try {
      await this.remoteFirefox.reloadAddon(addonId);
    }
    catch (error) {
      return {
        sourceDir,
        reloadError: error,
      };
    }

    return { sourceDir, reloadError: undefined };
  }

  public async reloadAllPlugins(): Promise<void> {
    this.assertReloadAllowed();
    for (const { sourceDir } of this.options.plugins.list) {
      const res = await this.reloadTemporaryPluginBySourceDir(sourceDir);
      if (res.reloadError instanceof Error) {
        logger.error(res.reloadError);
      }
    }
  }

  private assertReloadAllowed(): void {
    if (this.closed)
      throw new Error("Cannot reload temporary plugins: ZoteroRunner is closed.");
    if (this.closing)
      throw new Error("Cannot reload temporary plugins: ZoteroRunner is closing.");
  }

  private assertNotClosing(action: string): void {
    if (this.closing)
      throw new Error(`${action}: ZoteroRunner is closing.`);
    if (this.closed)
      throw new Error(`${action}: ZoteroRunner is closed.`);
  }

  /**
   * Gracefully stop the Zotero instance started by this runner.
   *
   * After startup has been verified, the request is written before ringing
   * the monitor addon's reload doorbell so a concurrent startup cannot
   * observe an unfinished quit request, then the runner waits until the
   * verified pid has actually exited before releasing the run lock.
   *
   * Before verification, close() is best-effort: it stops the spawned
   * launcher and marks the runner closed, while any in-flight run() aborts
   * at its next checkpoint and releases the run lock itself.
   */
  public close(): Promise<void> {
    if (this.closePromise)
      return this.closePromise;

    const pid = this.pid;
    const runDir = this.runDir;
    const token = this.runToken;
    if (pid === undefined || !runDir || !token) {
      // Startup was never verified, so there is no verified pid to signal or
      // wait for. The run lock (if any) belongs to the in-flight run(), which
      // will release it when it aborts; if no run() is in flight a stale lock
      // is reclaimed by the next acquireRunDir().
      this.closing = true;
      const closePromise = (async () => {
        try {
          this.remoteFirefox.disconnect();
          this.process?.kill();
        }
        finally {
          this.closed = true;
          this.closing = false;
        }
      })();
      this.closePromise = closePromise;
      return closePromise;
    }

    this.closing = true;
    const closePromise = this.closeVerifiedInstance(pid, runDir, token);
    this.closePromise = closePromise;
    return closePromise;
  }

  private async closeVerifiedInstance(
    pid: number,
    runDir: string,
    token: string,
  ): Promise<void> {
    // Zotero may have exited on its own (e.g. it crashed after startup was
    // verified). In that case there is nothing to signal: skip the doorbell
    // and just wait for the exit to be observed, then release the run lock.
    if (isPidRunning(pid)) {
      try {
        writeRunRequest(runDir, {
          quit: pid,
          token,
          profile: this.options.profile.path,
        });
        await this.remoteFirefox.reloadAddon(RUN_MONITOR_PLUGIN_ID);
      }
      catch (error) {
        // The doorbell may fail because Zotero exited concurrently (e.g. the
        // RDP connection dropped on exit). Only surface the failure when the
        // process is still alive; otherwise proceed to release the lock.
        if (isPidRunning(pid))
          throw error;
      }
      finally {
        this.remoteFirefox.disconnect();
      }
    }
    else {
      this.remoteFirefox.disconnect();
    }

    try {
      await waitForPidExit(pid, { timeoutMs: CLOSE_TIMEOUT_MS });
    }
    catch (error) {
      const reason = error instanceof Error
        ? error.message
        : String(error);
      throw new Error(
        `Failed to close Zotero process ${pid}: ${reason}. `
        + `The run lock was retained at ${runDir}; verify that pid ${pid} has exited, `
        + `then remove that directory before starting another run.`,
        { cause: error },
      );
    }

    releaseRunDir(runDir);
    this.closed = true;
    this.closing = false;
  }

  /**
   * Wait until the verified Zotero process has exited.
   */
  public async waitForExit(): Promise<void> {
    if (this.pid === undefined) {
      throw new Error(
        "Cannot wait for Zotero exit before Zotero startup has been verified.",
      );
    }
    await waitForPidExit(this.pid);
  }

  /**
   * @deprecated Use `close()` instead.
   */
  public exit(): Promise<void> {
    return this.close();
  }
}
