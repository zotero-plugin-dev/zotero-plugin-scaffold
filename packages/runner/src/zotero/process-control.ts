import { Buffer } from "node:buffer";
import { execSync } from "node:child_process";
import process from "node:process";
import { isLinux, isMacOS, isWindows } from "std-env";

/** Run the configured kill command override, or the built platform command. */
function runKillCommand(command: string): void {
  if (process.env.ZOTERO_PLUGIN_KILL_COMMAND) {
    execSync(process.env.ZOTERO_PLUGIN_KILL_COMMAND);
    return;
  }
  execSync(command);
}

/** Force-kill a single process by PID. */
export function killZoteroByPid(pid: number): void {
  runKillCommand(isWindows
    ? `taskkill /f /pid ${pid}`
    : `kill -9 ${pid}`);
}

/** True while the OS still reports the given PID. */
export function isPidAlive(pid: number): boolean {
  try {
    if (isWindows) {
      const out = execSync(`tasklist /fi "PID eq ${pid}" /nh`, { encoding: "utf8" });
      const pidColumn = String(pid);
      return out.split(/\r?\n/).some((line) => {
        const columns = line.trim().split(/\s+/);
        return columns[1] === pidColumn;
      });
    }
    execSync(`kill -0 ${pid}`);
    return true;
  }
  catch {
    return false;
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
      runKillCommand(`powershell -NoProfile -EncodedCommand ${encoded}`);
    }
    else if (isMacOS || isLinux) {
      runKillCommand(`pkill -9 -f "${profilePath}"`);
      // Linux: content processes share the profile path in /proc cmdline
      // (unlike Windows), so pkill -f already covers them.
    }
  }
  catch {
    // no matching process (already dead) — not an error
  }
}
