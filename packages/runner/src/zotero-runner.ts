import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { ZoteroBinaryInfo } from "./zotero/binary-locator.js";
import { Buffer } from "node:buffer";
import { execSync, spawn } from "node:child_process";
import { closeSync, openSync, writeSync } from "node:fs";
import { readdir, stat, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import process from "node:process";
import { dateFormat, isRunning, logger } from "@zotero-plugin/utils";
import { delay } from "es-toolkit";
import { ensureDir, ensureDirSync, outputFile, outputJSON, pathExists, readJSON, remove } from "fs-extra/esm";
import { isLinux, isMacOS, isWindows } from "std-env";
import { PrefsManager } from "./prefs-manager.js";
import { findZoteroBinary, validate, zoteroBinaryCandidates } from "./zotero/binary-locator.js";
import { ANSI_ESCAPE_RE, createMessageNormalizer } from "./zotero/log-normalizer.js";
import { prefs as defaultPrefs } from "./zotero/preference.js";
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

interface ProfileOptions {
  /** The Zotero profile directory. */
  path?: string;
  /** The Zotero data directory. When omitted, `--dataDir` is not passed. */
  dataDir?: string;
  // keepChanges?: boolean;
  createIfMissing?: boolean;
  customPrefs?: Record<string, string | number | boolean>;
}

interface BinaryOptions {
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

interface PluginsOptions {
  asProxy?: boolean;
  list: PluginInfo[];
}

interface PluginInfo {
  id: string;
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
 * shutdown. Helpers that act on a profile without a runner (cold-boot
 * cleanup, takeover checks) live as module-level functions below.
 */
export class ZoteroRunner {
  private options: InternalZoteroRunnerOptions;
  private remoteFirefox = new RemoteFirefox();
  /** The spawned Zotero process, once `run()` has started it. */
  public process?: ChildProcessWithoutNullStreams;
  /** Which Zotero this runner will start, and what its install says about itself. */
  public readonly binaryInfo: ZoteroBinaryInfo;

  constructor(options: ZoteroRunnerOptions) {
    const profilePath = options.profile?.path?.trim() || "./.scaffold/profile";
    const profileDataDir = options.profile?.dataDir?.trim() || "";

    let binaryInfo: ZoteroBinaryInfo;
    const explicitBinaryPath = options.binary?.path?.trim();
    if (explicitBinaryPath) {
      const info = validate(explicitBinaryPath);
      if (!info)
        throw new Error(zoteroNotFoundMessage([explicitBinaryPath]));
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
        debugLogDir: options.binary?.debugLogDir?.trim() || "./logs",
      },
      profile: {
        path: profilePath,
        dataDir: profileDataDir,
        createIfMissing: options.profile?.createIfMissing ?? true,
        customPrefs: options.profile?.customPrefs ?? {},
      },
      plugins: {
        asProxy: options.plugins?.asProxy ?? false,
        list: options.plugins?.list ?? [],
      },
    };

    logger.debug(this.options);
  }

  async run(): Promise<void> {
    // Get a Zotero profile with the custom Prefs set (a new or a cloned one)
    // Pre-install extensions as proxy if needed (and disable auto-reload if you do)
    await this.setupProfile();

    // Start Zotero process and connect to the Zotero instance on RDP
    await this.startZoteroInstance();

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
    if (!await pathExists(path)) {
      if (!createIfMissing)
        throw new Error("The 'profile.path' does not exist and 'createIfMissing' is false.");
      await this.createProfile(path);
    }

    // Setup prefs.js
    const prefsPath = join(path, "prefs.js");
    const prefsManager = new PrefsManager("user_pref");
    prefsManager.setPrefs(defaultPrefs);
    if (await pathExists(prefsPath))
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
    await ensureDir(path);
  }

  private async startZoteroInstance() {
    // Build args
    let args: string[] = ["--purgecaches", "no-remote"];
    if (this.options.profile.path) {
      args.push("-profile", resolve(this.options.profile.path));
    }
    if (this.options.profile.dataDir) {
      // '--dataDir' required absolute path
      args.push("--dataDir", resolve(this.options.profile.dataDir));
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
    if (this.options.binary.args) {
      args = [
        ...args,
        ...this.options.binary.args,
      ];
    }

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
    this.process = spawn(this.options.binary.path, args, { env });
    logger.debug(`Zotero started, pid: ${this.process.pid}`);

    if (this.options.binary.debugLog) {
      const logDir = resolve(this.options.binary.debugLogDir);
      ensureDirSync(logDir);
      void cleanupOldLogs(logDir);

      const time = dateFormat("YYYYmmdd-HHMMSS", new Date());
      const outPath = join(logDir, `zotero-${time}.log`);
      const errPath = join(logDir, `zotero-${time}-stderr.log`);
      const outFd = openSync(outPath, "a");
      const errFd = openSync(errPath, "a");

      logger.info(`Zotero output logs: ${outPath} / ${errPath}`);

      const stdoutNormalizer = createMessageNormalizer(line => writeSync(outFd, `${line}\n`));
      const stderrDecoder = new TextDecoder("utf-8");
      this.process.stdout?.on("data", data => stdoutNormalizer.push(data));
      this.process.stderr?.on("data", (data) => {
        const text = stderrDecoder.decode(data, { stream: true }).replace(ANSI_ESCAPE_RE, "");
        writeSync(errFd, text);
      });
      this.process.on("close", () => {
        stdoutNormalizer.flush();
        const stderrTail = stderrDecoder.decode();
        if (stderrTail)
          writeSync(errFd, stderrTail.replace(ANSI_ESCAPE_RE, ""));
        closeSync(outFd);
        closeSync(errFd);
      });
    }
    else {
      // Always consume stdout/stderr (even when logging is off) to avoid
      // blocking Zotero on a full pipe buffer.
      this.process.stdout?.on("data", () => {});
      this.process.stderr?.on("data", () => {});
    }

    logger.debug("Connecting to the remote Firefox debugger...");
    await this.remoteFirefox.connect(remotePort);
    logger.debug(`Connected to the remote Firefox debugger on port: ${remotePort}`);
  }

  private async installTemporaryPlugins() {
    // Install all the temporary addons.
    for (const plugin of this.options.plugins.list) {
      const addonId = await this.remoteFirefox
        .installTemporaryAddon(resolve(plugin.sourceDir))
        .then((installResult) => {
          return installResult.addon.id;
        });

      if (!addonId) {
        throw new Error("Unexpected missing addonId in the installAsTemporaryAddon result");
      }
    }
  }

  private async installProxyPlugin(id: string, sourceDir: string) {
    // Create a proxy file
    const addonProxyFilePath = join(this.options.profile.path, `extensions/${id}`);
    const buildPath = resolve(sourceDir);

    await outputFile(addonProxyFilePath, buildPath);
    logger.debug(
      [
        `Addon proxy file has been updated.`,
        `  File path: ${addonProxyFilePath}`,
        `  Addon path: ${buildPath}`,
      ].join("\n"),
    );

    // Delete XPI file
    const addonXpiFilePath = join(this.options.profile.path, `extensions/${id}.xpi`);
    if (await pathExists(addonXpiFilePath)) {
      await remove(addonXpiFilePath);
      logger.debug(`XPI file found, removed.`);
    }

    // Force enable plugin in extensions.json
    const addonInfoFilePath = join(this.options.profile.path, "extensions.json");
    if (await pathExists(addonInfoFilePath)) {
      const content = await readJSON(addonInfoFilePath) as { addons: AddonInfo[] };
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
    const addonId = this.options.plugins.list.find(p => p.sourceDir === sourceDir)?.id;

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

  private async reloadAllTemporaryPlugins() {
    for (const { sourceDir } of this.options.plugins.list) {
      const res = await this.reloadTemporaryPluginBySourceDir(sourceDir);
      if (res.reloadError instanceof Error) {
        logger.error(res.reloadError);
      }
    }
  }

  public async reloadProxyPluginByZToolkit(id: string, name: string, version: string): Promise<void> {
    const reloadScript = `
    (async () => {
    Services.obs.notifyObservers(null, "startupcache-invalidate", null);
    const { AddonManager } = ChromeUtils.import("resource://gre/modules/AddonManager.jsm");
    const addon = await AddonManager.getAddonByID("${id}");
    await addon.reload();
    const progressWindow = new Zotero.ProgressWindow({ closeOnClick: true });
    progressWindow.changeHeadline("${name} Hot Reload");
    progressWindow.progress = new progressWindow.ItemProgress(
        "chrome://zotero/skin/tick.png",
        "VERSION=${version}, BUILD=${new Date().toLocaleString()}. By zotero-plugin-toolkit"
    );
    progressWindow.progress.setProgress(100);
    progressWindow.show();
    progressWindow.startCloseTimer(5000);
    })()`;
    const url = `zotero://ztoolkit-debug/?run=${encodeURIComponent(
      reloadScript,
    )}`;
    const startZoteroCmd = `"${this.options.binary.path}" --purgecaches -profile "${this.options.profile.path}"`;
    const command = `${startZoteroCmd} -url "${url}"`;
    execSync(command);
  }

  // Do not use this method if possible,
  // as frequent execSync can cause Zotero to crash.
  private async reloadAllProxyPlugins() {
    for (const { id } of this.options.plugins.list) {
      await this.reloadProxyPluginByZToolkit(id, id, id);
      await delay(2000);
    }
  }

  public async reloadAllPlugins(): Promise<void> {
    if (this.options.plugins.asProxy)
      await this.reloadAllProxyPlugins();
    else
      await this.reloadAllTemporaryPlugins();
  }

  /**
   * True if a Zotero process using this runner's profile is still running.
   * Instance-level wrapper over `isZoteroRunningByProfile`: callers that
   * hold a runner should use this instead of re-deriving the profile path.
   */
  public isRunning(): boolean {
    return isZoteroRunningByProfile(resolve(this.options.profile.path));
  }

  /**
   * Stop the Zotero instance this runner started.
   *
   * Zotero restarts itself on first launch (`setupProfile` nulls
   * `extensions.lastAppBuildId`/`lastAppVersion`, forcing an "update"
   * restart), so the spawned PID may already have been replaced. Every
   * instance whose command line uses this runner's profile is killed — an
   * image-wide kill (`taskkill /im zotero.exe`) would take down sibling
   * instances of parallel projects.
   */
  public exit(): void {
    this.process?.kill();
    // Nothing left on this profile means Zotero is done, so the force kills
    // below would only report a failure.
    if (!this.isRunning())
      return;

    killZoteroByProfile(resolve(this.options.profile.path));
    // Belt & suspenders: force-kill the original PID if it survived.
    const pid = this.process?.pid;
    if (pid && isPidAlive(pid)) {
      try {
        if (process.env.ZOTERO_PLUGIN_KILL_COMMAND) {
          execSync(process.env.ZOTERO_PLUGIN_KILL_COMMAND);
        }
        else if (isWindows) {
          execSync(`taskkill /f /pid ${pid}`);
        }
        else if (isMacOS || isLinux) {
          execSync(`kill -9 ${pid}`);
        }
        else {
          logger.error("No commands found for this operating system.");
        }
      }
      catch {
        logger.fail("Kill Zotero failed.");
      }
    }
  }
}

/** The only "not found" text in the project. The search list is what makes it actionable. */
function zoteroNotFoundMessage(searched: string[]): string {
  return [
    "Zotero binary not found.",
    "Looked in:",
    ...searched.map(candidate => `  - ${candidate}`),
    "Set ZOTERO_PLUGIN_ZOTERO_BIN_PATH to point at your Zotero executable.",
  ].join("\n");
}

/** True while the OS still reports the given PID. */
function isPidAlive(pid: number): boolean {
  try {
    if (isWindows) {
      const out = execSync(`tasklist /fi "PID eq ${pid}" /nh`, { encoding: "utf8" });
      return out.includes(String(pid));
    }
    execSync(`kill -0 ${pid}`);
    return true;
  }
  catch {
    return false;
  }
}

/**
 * True if a Zotero process whose command line references the profile path is
 * still running.
 */
export function isZoteroRunningByProfile(profilePath: string): boolean {
  try {
    if (isWindows) {
      const escaped = profilePath.replaceAll("'", "''");
      const script = `$ProgressPreference = 'SilentlyContinue'; `
        + `[bool](Get-CimInstance Win32_Process -Filter "Name='zotero.exe'" `
        + `| Where-Object { $_.CommandLine -like '*${escaped}*' })`;
      const encoded = Buffer.from(script, "utf16le").toString("base64");
      const out = execSync(`powershell -NoProfile -EncodedCommand ${encoded}`, { encoding: "utf8" });
      return out.trim().endsWith("True");
    }
    execSync(`pgrep -f "${profilePath}"`, { stdio: "ignore" });
    return true;
  }
  catch {
    return false;
  }
}

/**
 * Kills every Zotero process whose command line references the profile path.
 */
export function killZoteroByProfile(profilePath: string): void {
  try {
    if (process.env.ZOTERO_PLUGIN_KILL_COMMAND) {
      execSync(process.env.ZOTERO_PLUGIN_KILL_COMMAND);
    }
    else if (isWindows) {
      // -EncodedCommand (UTF-16LE base64) avoids the nested-quote mangling
      // that execSync → cmd.exe would inflict on a plain -Command string.
      const escaped = profilePath.replaceAll("'", "''");
      // Plain string segments (NOT one template literal): eslint --fix once
      // re-flowed a comment inside `${ ... }` into a unary-plus template
      // (`` ${+`...`} ``), which evaluated to NaN and broke the script —
      // the error was swallowed and Zotero survived shutdown.
      const script = [
        "$ProgressPreference = 'SilentlyContinue'; ",
        "$all = Get-CimInstance Win32_Process -Filter \"Name='zotero.exe'\"; ",
        "$ids = @{}; ",
        "$all | ForEach-Object { $ids[$_.ProcessId] = $true }; ",
        // kill the profile's main process with its whole tree, plus
        // orphaned content processes whose main process is already gone
        // (their command line has no profile path, so the filter above
        // cannot see them — they hold profile locks and break the next boot)
        `$all | Where-Object { $_.CommandLine -like '*${escaped}*' } `,
        "| ForEach-Object { taskkill /f /t /pid $_.ProcessId 2>$null | Out-Null }; ",
        "$all | Where-Object { $_.CommandLine -like '*-contentproc*' -and -not $ids[$_.ParentProcessId] } ",
        "| ForEach-Object { taskkill /f /pid $_.ProcessId 2>$null | Out-Null };",
      ].join("");
      const encoded = Buffer.from(script, "utf16le").toString("base64");
      execSync(`powershell -NoProfile -EncodedCommand ${encoded}`);
    }
    else if (isMacOS || isLinux) {
      execSync(`pkill -9 -f "${profilePath}"`);
      // Linux: content processes share the profile path in /proc cmdline
      // (unlike Windows), so pkill -f already covers them.
    }
  }
  catch {
    // no matching process (already dead) — not an error
  }
}

/**
 * Kills every running Zotero instance. Only used as a manual cleanup helper;
 * `ZoteroRunner.exit()` targets its own profile.
 */
export function killZotero(): void {
  function kill() {
    try {
      if (process.env.ZOTERO_PLUGIN_KILL_COMMAND) {
        execSync(process.env.ZOTERO_PLUGIN_KILL_COMMAND);
      }
      else if (isWindows) {
        execSync("taskkill /f /im zotero.exe");
      }
      else if (isMacOS) {
        execSync("kill -9 $(ps -x | grep zotero)");
      }
      else if (isLinux) {
        execSync("pkill -9 zotero");
      }
      else {
        logger.error("No commands found for this operating system.");
      }
    }
    catch {
      logger.fail("Kill Zotero failed.");
    }
  }

  if (isRunning("zotero")) {
    kill();
  }
  else {
    logger.fail("No Zotero instance is currently running.");
  }
}

/**
 * Remove Zotero log files (matching `zotero-*.log`) in `dir` that are
 * older than 7 days (fixed, not configurable). Only files matching the
 * runner's naming scheme are touched; missing directories and vanished files
 * are ignored.
 */
export async function cleanupOldLogs(dir: string): Promise<void> {
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  let names: string[];
  try {
    names = await readdir(dir);
  }
  catch {
    return;
  }
  await Promise.all(names
    .filter(name => name.startsWith("zotero-") && name.endsWith(".log"))
    .map(async (name) => {
      try {
        if ((await stat(join(dir, name))).mtimeMs < cutoff)
          await unlink(join(dir, name));
      }
      catch {
        // The file may be gone by now (removed concurrently)
      }
    }));
}
