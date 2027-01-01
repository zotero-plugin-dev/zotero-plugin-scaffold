import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { Buffer } from "node:buffer";
import { execSync } from "node:child_process";
import process from "node:process";
import { isLinux, isMacOS, isWindows } from "std-env";

const DEFAULT_PID_POLL_INTERVAL_MS = 250;

export const GRACEFUL_QUIT_TIMEOUT_MS = 15_000;
export const KILL_TIMEOUT_MS = 5_000;

export function waitForSpawn(
  child: ChildProcessWithoutNullStreams,
): Promise<void> {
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

export interface WaitForPidExitOptions {
  intervalMs?: number;
  timeoutMs?: number;
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Probe a PID without delivering a signal.
 *
 * ESRCH means the process does not exist. EPERM still proves that it exists,
 * but belongs to another user.
 */
export function isPidRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  }
  catch (error) {
    const code = errorCode(error);
    if (code === "ESRCH")
      return false;
    if (code === "EPERM")
      return true;
    throw error;
  }
}

export async function waitForPidExit(
  pid: number,
  options: WaitForPidExitOptions = {},
): Promise<void> {
  const intervalMs = options.intervalMs ?? DEFAULT_PID_POLL_INTERVAL_MS;
  const timeoutMs = options.timeoutMs;
  const startedAt = Date.now();

  while (isPidRunning(pid)) {
    if (timeoutMs !== undefined) {
      const elapsed = Date.now() - startedAt;
      if (elapsed >= timeoutMs) {
        throw new Error(
          `Timed out after ${timeoutMs}ms waiting for process ${pid} to exit.`,
        );
      }
      await sleep(Math.min(intervalMs, timeoutMs - elapsed));
    }
    else {
      await sleep(intervalMs);
    }
  }
}

/** Escape a literal string for use inside an ERE (pgrep -f pattern). */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
    execSync(`pgrep -f "(^|/)zotero[^/[:space:]]*([[:space:]]|$).*${escapeRegExp(profilePath)}"`, { stdio: "ignore" });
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
    if (isWindows) {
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
