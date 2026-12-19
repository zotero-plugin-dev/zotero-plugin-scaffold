import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { Buffer } from "node:buffer";
import EventEmitter from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { captureOutputToLogFiles, cleanupOldLogs, createMessageNormalizer, sanitizeZoteroMessage } from "./log.js";

vi.mock("@zotero-plugin/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@zotero-plugin/utils")>();
  return {
    ...actual,
    logger: {
      debug: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      error: vi.fn(),
      fail: vi.fn(),
      tip: vi.fn(),
      success: vi.fn(),
    },
  };
});

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempLogDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "zps-logs-"));
  tempDirs.push(dir);
  return dir;
}

function makeFakeChild(): EventEmitter & {
  stdout: EventEmitter;
  stderr: EventEmitter;
} {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    stderr: EventEmitter;
  };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  return child;
}

/**
 * Real capture from the zotero-linter output discussed in the issue:
 * Zotero dumps each `Zotero.debug()` message as
 * `zotero(level)(\x1b[31;40m+delta\x1b[0m): message\n\n`, where message may
 * itself contain `\n` because zotero-plugin-toolkit's `log()` joins its
 * arguments with `\n`.
 */
const realCapture
  = "zotero(3)(\x1B[31;40m+0008072\x1B[0m): [Linter]\n[Runner]\nAdd tasks at 12:48:13 PM\n\n"
    + "zotero(3)(+0000132): [Linter]\n[Runner]\nOptions map:\n{}\n\n"
    + "zotero(3)(+0000002): [Linter]\n[Runner]\n[ConcurrentCaller] Running function (1/1 running, 0 queued)\n\n"
    + "zotero(3)(+0000001): [Linter]\n[Runner]\nLinting item 2047\n\n"
    + "zotero(3)(+0000000): [Linter]\n[Runner]\nApplying correct-title-sentence-case\n\n"
    + "zotero(4)(+0000013): Item 2047 has not changed\n\n"
    + "zotero(3)(+0000001): [Linter]\n[Runner]\n[ConcurrentCaller] Done with function (0/1 running, 0 queued)\n\n"
    + "zotero(3)(+0000001): [Linter]\n[Runner]\n[ConcurrentCaller] All tasks are done\n\n"
    + "zotero(3)(+0000001): [Linter]\n[data-loader]\nData cache cleared\n\n"
    + "zotero(3)(+0000000): [Linter]\n[Runner]\nBatch tasks completed in 0.151s\n\n";

const expectedCleanLines = [
  "(3)(+0008072): [Linter] [Runner] Add tasks at 12:48:13 PM",
  "(3)(+0000132): [Linter] [Runner] Options map: {}",
  "(3)(+0000002): [Linter] [Runner] [ConcurrentCaller] Running function (1/1 running, 0 queued)",
  "(3)(+0000001): [Linter] [Runner] Linting item 2047",
  "(3)(+0000000): [Linter] [Runner] Applying correct-title-sentence-case",
  "(4)(+0000013): Item 2047 has not changed",
  "(3)(+0000001): [Linter] [Runner] [ConcurrentCaller] Done with function (0/1 running, 0 queued)",
  "(3)(+0000001): [Linter] [Runner] [ConcurrentCaller] All tasks are done",
  "(3)(+0000001): [Linter] [data-loader] Data cache cleared",
  "(3)(+0000000): [Linter] [Runner] Batch tasks completed in 0.151s",
];

describe("sanitizeZoteroMessage", () => {
  it("strips ANSI codes, the zotero prefix, and interior line breaks", () => {
    expect(sanitizeZoteroMessage(
      "zotero(3)(\x1B[31;40m+0008072\x1B[0m): [Linter]\n[Runner]\nAdd tasks at 12:48:13 PM",
    )).toBe("(3)(+0008072): [Linter] [Runner] Add tasks at 12:48:13 PM");
  });

  it("keeps messages without the zotero prefix intact", () => {
    expect(sanitizeZoteroMessage("(4)(+0000013): Item 2047 has not changed"))
      .toBe("(4)(+0000013): Item 2047 has not changed");
  });

  it("only strips the dump prefix, not a literal 'zotero' in the message", () => {
    expect(sanitizeZoteroMessage("zotero(3)(+0000001): zotero bug"))
      .toBe("(3)(+0000001): zotero bug");
  });

  it("returns an empty string for blank input", () => {
    expect(sanitizeZoteroMessage("")).toBe("");
    expect(sanitizeZoteroMessage("\n\n")).toBe("");
  });
});

describe("createMessageNormalizer", () => {
  it("emits one clean line per message from the real capture", () => {
    const lines: string[] = [];
    const normalizer = createMessageNormalizer(line => lines.push(line));

    normalizer.push(realCapture);
    normalizer.flush();

    expect(lines).toEqual(expectedCleanLines);
  });

  it("buffers messages split across arbitrary chunk boundaries", () => {
    const lines: string[] = [];
    const normalizer = createMessageNormalizer(line => lines.push(line));
    const cut = realCapture.indexOf("Applying correct-") + 1;

    normalizer.push(realCapture.slice(0, cut));
    normalizer.push(realCapture.slice(cut));
    normalizer.flush();

    expect(lines).toEqual(expectedCleanLines);
  });

  it("emits each message as it completes, before the stream ends", () => {
    const lines: string[] = [];
    const normalizer = createMessageNormalizer(line => lines.push(line));

    normalizer.push(realCapture);
    expect(lines).toEqual(expectedCleanLines);
  });

  it("flushes a trailing message without the \\n\\n terminator", () => {
    const lines: string[] = [];
    const normalizer = createMessageNormalizer(line => lines.push(line));

    normalizer.push("zotero(4)(+0000013): Item 2047 has not changed");
    normalizer.flush();

    expect(lines).toEqual(["(4)(+0000013): Item 2047 has not changed"]);
  });

  it("skips empty messages from consecutive \\n\\n separators", () => {
    const lines: string[] = [];
    const normalizer = createMessageNormalizer(line => lines.push(line));

    normalizer.push("zotero(3)(+0000001): hi\n\n\n\nzotero(3)(+0000002): bye\n\n");
    normalizer.flush();

    expect(lines).toEqual(["(3)(+0000001): hi", "(3)(+0000002): bye"]);
  });

  it("normalizes CRLF line endings to LF", () => {
    const lines: string[] = [];
    const normalizer = createMessageNormalizer(line => lines.push(line));

    normalizer.push("zotero(3)(+0000001): [Linter]\r\n[Runner]\r\nData cache cleared\r\n\r\n");
    normalizer.flush();

    expect(lines).toEqual(["(3)(+0000001): [Linter] [Runner] Data cache cleared"]);
  });

  it("keeps non-debug output (DevTools banner) line breaks intact", () => {
    const lines: string[] = [];
    const normalizer = createMessageNormalizer(line => lines.push(line));

    normalizer.push(
      "DevTools Server for Browser Toolbox listening on port: 60529\n"
      + "Starting Browser Toolbox D:\\Code\\zotero\\tools\\zotero-beta-build\\zotero.exe -foreground\n"
      + "Started devtools server on 60525\n"
      + "zotero(3)(+0000000): Using data directory C:\\Users\\northword\\Zotero\n\n",
    );
    normalizer.flush();

    expect(lines).toEqual([
      "DevTools Server for Browser Toolbox listening on port: 60529",
      "Starting Browser Toolbox D:\\Code\\zotero\\tools\\zotero-beta-build\\zotero.exe -foreground",
      "Started devtools server on 60525",
      "(3)(+0000000): Using data directory C:\\Users\\northword\\Zotero",
    ]);
  });

  it("flattens only zotero messages, not the raw lines around them", () => {
    const lines: string[] = [];
    const normalizer = createMessageNormalizer(line => lines.push(line));

    normalizer.push(
      "Started devtools server on 60525\n"
      + "zotero(3)(+0000001): [Linter]\n[Runner]\nAdd tasks at 12:48:13 PM\n\n"
      + "zotero(3)(+0000000): [Linter]\n[Runner]\nBatch tasks completed\n\n"
      + "DevTools: shutdown\n",
    );
    normalizer.flush();

    expect(lines).toEqual([
      "Started devtools server on 60525",
      "(3)(+0000001): [Linter] [Runner] Add tasks at 12:48:13 PM",
      "(3)(+0000000): [Linter] [Runner] Batch tasks completed",
      "DevTools: shutdown",
    ]);
  });

  it("keeps multi-line structured output (varDump JSON) readable", () => {
    const lines: string[] = [];
    const normalizer = createMessageNormalizer(line => lines.push(line));

    normalizer.push(
      "zotero(3)(+0000000): {\n"
      + "    \"userID\": 11729930\n"
      + "    \"username\": \"northword-dev\"\n"
      + "    \"displayName\": \"\"\n"
      + "    \"access\": {\n"
      + "        \"user\": {\n"
      + "            \"library\": true\n"
      + "            \"files\": true\n"
      + "            \"notes\": true\n"
      + "            \"write\": true\n"
      + "        }\n"
      + "        \"groups\": {\n"
      + "            \"all\": {\n"
      + "                \"library\": true\n"
      + "                \"write\": true\n"
      + "            }\n"
      + "        }\n"
      + "    }\n"
      + "}\n\n",
    );
    normalizer.flush();

    expect(lines).toEqual([
      "(3)(+0000000): {",
      "    \"userID\": 11729930",
      "    \"username\": \"northword-dev\"",
      "    \"displayName\": \"\"",
      "    \"access\": {",
      "        \"user\": {",
      "            \"library\": true",
      "            \"files\": true",
      "            \"notes\": true",
      "            \"write\": true",
      "        }",
      "        \"groups\": {",
      "            \"all\": {",
      "                \"library\": true",
      "                \"write\": true",
      "            }",
      "        }",
      "    }",
      "}",
    ]);
  });

  it("supports structured output followed by a flat message", () => {
    const lines: string[] = [];
    const normalizer = createMessageNormalizer(line => lines.push(line));

    normalizer.push(
      "zotero(3)(+0000000): {\n"
      + "    \"a\": 1\n"
      + "}\n\n"
      + "zotero(3)(+0000001): [Linter]\n[Runner]\nBatch tasks completed\n\n",
    );
    normalizer.flush();

    expect(lines).toEqual([
      "(3)(+0000000): {",
      "    \"a\": 1",
      "}",
      "(3)(+0000001): [Linter] [Runner] Batch tasks completed",
    ]);
  });

  it("does not corrupt multi-byte characters split across chunks", () => {
    const lines: string[] = [];
    const normalizer = createMessageNormalizer(line => lines.push(line));
    const raw = "zotero(3)(+0000001): [Linter] 数据 测试\n\n";
    const buf = Buffer.from(raw);
    const byteCut = Buffer.byteLength("zotero(3)(+0000001): [Linter] 数") + 1; // cut inside the 3-byte char

    normalizer.push(buf.subarray(0, byteCut));
    normalizer.push(buf.subarray(byteCut));
    normalizer.flush();

    expect(lines).toEqual(["(3)(+0000001): [Linter] 数据 测试"]);
  });
});

describe("cleanupOldLogs", () => {
  it("removes old zotero logs and keeps fresh & unrelated files", async () => {
    const dir = makeTempLogDir();
    const oldOut = join(dir, "zotero-20240101-000000.log");
    const oldErr = join(dir, "zotero-20240101-000000-stderr.log");
    const freshOut = join(dir, "zotero-20250827-175034.log");
    const unrelated = join(dir, "other.log");

    writeFileSync(oldOut, "old");
    writeFileSync(oldErr, "old");
    writeFileSync(freshOut, "fresh");
    writeFileSync(unrelated, "unrelated");

    const oldTime = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    utimesSync(oldOut, oldTime, oldTime);
    utimesSync(oldErr, oldTime, oldTime);

    await cleanupOldLogs(dir);

    expect(existsSync(oldOut)).toBe(false);
    expect(existsSync(oldErr)).toBe(false);
    expect(existsSync(freshOut)).toBe(true);
    expect(existsSync(unrelated)).toBe(true);
  });

  it("ignores a missing directory", async () => {
    const dir = join(tmpdir(), "zps-logs-missing", String(Date.now()));
    await expect(cleanupOldLogs(dir)).resolves.toBeUndefined();
  });

  it("does not touch files outside the zotero-*.log glob", async () => {
    const dir = makeTempLogDir();
    const notZotero = join(dir, "scaffold.log");
    writeFileSync(notZotero, "x");

    await cleanupOldLogs(dir);

    expect(existsSync(notZotero)).toBe(true);
    expect(readdirSync(dir)).toEqual(["scaffold.log"]);
  });
});

describe("captureOutputToLogFiles", () => {
  it("creates the log directory and files and returns their paths", () => {
    const baseDir = makeTempLogDir();
    const logDir = join(baseDir, "nested");
    const child = makeFakeChild();

    const { outPath, errPath } = captureOutputToLogFiles(
      child as unknown as ChildProcessWithoutNullStreams,
      logDir,
    );

    expect(existsSync(outPath)).toBe(true);
    expect(existsSync(errPath)).toBe(true);
    expect(basename(outPath)).toMatch(/^zotero-\d{8}-\d{6}\.log$/);
    expect(basename(errPath)).toMatch(/^zotero-\d{8}-\d{6}-stderr\.log$/);

    child.emit("close");
  });

  it("writes normalized stdout and ANSI-stripped stderr", () => {
    const dir = makeTempLogDir();
    const child = makeFakeChild();
    const { outPath, errPath } = captureOutputToLogFiles(
      child as unknown as ChildProcessWithoutNullStreams,
      dir,
    );

    child.stdout.emit("data", Buffer.from(
      "zotero(3)(\x1B[31;40m+0000001\x1B[0m): hello\nworld\n\n"
      + "DevTools banner\n",
    ));
    child.stderr.emit("data", Buffer.from("\x1B[31mboom\x1B[0m\n"));
    child.emit("close");

    expect(readFileSync(outPath, "utf8")).toBe("(3)(+0000001): hello world\nDevTools banner\n");
    expect(readFileSync(errPath, "utf8")).toBe("boom\n");
  });

  it("flushes pending output on close and closes the file descriptors", () => {
    const dir = makeTempLogDir();
    const child = makeFakeChild();
    const { outPath, errPath } = captureOutputToLogFiles(
      child as unknown as ChildProcessWithoutNullStreams,
      dir,
    );

    child.stdout.emit("data", "zotero(3)(+0000001): trailing");
    child.emit("close");

    expect(readFileSync(outPath, "utf8")).toBe("(3)(+0000001): trailing\n");
    expect(readFileSync(errPath, "utf8")).toBe("");
    expect(() => child.stdout.emit("data", "zotero(3)(+0000001): after close\n\n")).toThrow();
  });
});
