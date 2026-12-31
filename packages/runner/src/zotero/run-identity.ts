/*
 * This file is part of Zotero Plugin Scaffold, distributed under the terms of
 * the GNU Affero General Public License (AGPL-3.0-or-later).
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * For details, see the LICENSE file in the root of this project.
 */

import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";

export interface AcquiredRun {
  runDir: string;
  token: string;
}

export interface WaitForPidExitOptions {
  intervalMs?: number;
  timeoutMs?: number;
}

interface RunOwner {
  pid: number;
  token: string;
}

const DEFAULT_PID_POLL_INTERVAL_MS = 250;

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function readRunOwner(runDir: string): RunOwner | undefined {
  try {
    const owner = JSON.parse(
      readFileSync(join(runDir, "owner.json"), "utf8"),
    ) as Partial<RunOwner>;
    if (
      typeof owner.pid === "number"
      && Number.isInteger(owner.pid)
      && owner.pid > 0
      && typeof owner.token === "string"
      && owner.token.length > 0
    ) {
      return { pid: owner.pid, token: owner.token };
    }
  }
  catch {
    // Missing or partially written owner data is treated as a live lock: a
    // concurrent runner may be between mkdirSync() and writing owner.json.
  }
  return undefined;
}

function activeRunError(runDir: string, pid?: number): Error {
  const owner = pid === undefined
    ? "pid unknown"
    : `pid ${pid}`;
  return new Error(
    `this profile already has an active scaffold run (${owner}): ${runDir}`,
  );
}

/**
 * Claim the run directory beside a Zotero profile.
 *
 * The non-recursive mkdir is the lock primitive. A lock owned by a dead
 * process is reclaimed once; a live or unreadable lock is never removed.
 */
export function acquireRunDir(profilePath: string): AcquiredRun {
  const runDir = `${profilePath}.scaffold-run`;
  mkdirSync(dirname(runDir), { recursive: true });

  let created = false;
  try {
    mkdirSync(runDir);
    created = true;
  }
  catch (error) {
    if (errorCode(error) !== "EEXIST")
      throw error;
  }

  if (!created) {
    const owner = readRunOwner(runDir);
    if (!owner)
      throw activeRunError(runDir);

    if (isPidRunning(owner.pid))
      throw activeRunError(runDir, owner.pid);

    rmSync(runDir, { recursive: true, force: true });
    try {
      mkdirSync(runDir);
    }
    catch (error) {
      if (errorCode(error) === "EEXIST") {
        const currentOwner = readRunOwner(runDir);
        throw activeRunError(runDir, currentOwner?.pid ?? owner.pid);
      }
      throw error;
    }
  }

  const token = randomUUID();
  const owner: RunOwner = { pid: process.pid, token };
  try {
    writeFileSync(
      join(runDir, "owner.json"),
      `${JSON.stringify(owner, null, 2)}\n`,
      "utf8",
    );
  }
  catch (error) {
    rmSync(runDir, { recursive: true, force: true });
    throw error;
  }

  return { runDir, token };
}

export function releaseRunDir(runDir: string): void {
  rmSync(runDir, { recursive: true, force: true });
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
