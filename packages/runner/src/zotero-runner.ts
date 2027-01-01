import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { ZoteroBinaryInfo } from "./zotero/binary-locator.js";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import process from "node:process";
import { logger, outputFile, outputJSON, readJSON } from "@zotero-plugin/utils";
import { PrefsManager } from "./prefs-manager.js";
import { findZoteroBinary, validateZoteroBinary, zoteroBinaryCandidates, zoteroNotFoundMessage } from "./zotero/binary-locator.js";
import { captureOutputToLogFiles } from "./zotero/log.js";
import { prefs as defaultPrefs } from "./zotero/preference.js";
import {
  GRACEFUL_QUIT_TIMEOUT_MS,
  isPidRunning,
  isZoteroRunningByProfile,
  KILL_TIMEOUT_MS,
  killZoteroByProfile,
  waitForPidExit,
  waitForSpawn,
} from "./zotero/process-control.js";
import { findFreeTcpPort, RemoteFirefox } from "./zotero/remote-zotero.js";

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
  /** The verified Zotero process id reported by the remote debugger. */
  public pid?: number;
  /** Which Zotero this runner will start, and what its install says about itself. */
  public readonly binaryInfo: ZoteroBinaryInfo;
  private closePromise?: Promise<void>;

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
    if (this.closePromise)
      throw new Error("ZoteroRunner cannot be restarted after exit().");

    try {
      // Get a Zotero profile with the custom Prefs set (a new or a cloned one)
      // Pre-install extensions as proxy if needed (and disable auto-reload if you do)
      await this.setupProfile();

      if (this.closePromise)
        throw new Error("Zotero startup aborted");

      // Start Zotero process and connect to the Zotero instance on RDP
      await this.startZoteroInstance();
    }
    catch (error) {
      this.remoteFirefox.disconnect();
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
      () => spawnFailed || this.closePromise !== undefined,
    );
    logger.debug(`Connected to the remote Firefox debugger on port: ${remotePort}`);

    const { pid } = await this.remoteFirefox.getMainProcessInfo();
    if (this.closePromise)
      throw new Error("Zotero startup aborted");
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
    await this.remoteFirefox.reloadAddon(id);
  }

  public async reloadTemporaryPluginBySourceDir(sourceDir: string): Promise<{
    sourceDir: string;
    reloadError: unknown;
  }> {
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
    for (const { sourceDir } of this.options.plugins.list) {
      const res = await this.reloadTemporaryPluginBySourceDir(sourceDir);
      if (res.reloadError instanceof Error) {
        logger.error(res.reloadError);
      }
    }
  }

  /**
   * Stop the Zotero instance started by this runner.
   *
   * After startup has been verified, `exit()` asks the verified process to quit
   * gracefully, then kills that pid and waits before falling back to stopping
   * processes by profile path. Before verification, `exit()` stops the spawned
   * launcher and falls back to killing processes by profile path when launch
   * has started, because the launcher may have already handed off to the real
   * Zotero process.
   */
  public exit(): Promise<void> {
    if (this.closePromise)
      return this.closePromise;

    this.closePromise = this.stopInstance(this.pid);
    return this.closePromise;
  }

  private async stopInstance(pid: number | undefined): Promise<void> {
    if (pid === undefined) {
      this.remoteFirefox.disconnect();
      this.process?.kill();
      if (this.process?.pid !== undefined)
        killZoteroByProfile(this.options.profile.path);
      return;
    }

    if (!isPidRunning(pid)) {
      this.remoteFirefox.disconnect();
      return;
    }

    try {
      await this.remoteFirefox.requestGracefulQuit();
      await waitForPidExit(pid, { timeoutMs: GRACEFUL_QUIT_TIMEOUT_MS });
      return;
    }
    catch {
      // Fall through to killing the verified pid.
    }
    finally {
      this.remoteFirefox.disconnect();
    }

    if (!isPidRunning(pid))
      return;

    try {
      process.kill(pid);
      await waitForPidExit(pid, { timeoutMs: KILL_TIMEOUT_MS });
      return;
    }
    catch {
      // Fall through to the profile fallback.
    }

    if (!isPidRunning(pid))
      return;

    killZoteroByProfile(this.options.profile.path);
    await waitForPidExit(pid, { timeoutMs: KILL_TIMEOUT_MS });
  }

  /**
   * True if a Zotero process using this runner's profile is still running.
   */
  public isRunning(): boolean {
    return isZoteroRunningByProfile(this.options.profile.path);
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
}
