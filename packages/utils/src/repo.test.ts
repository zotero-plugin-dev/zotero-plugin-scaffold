import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterEach, describe, expect, it } from "vitest";
import { resolveRepo } from "./repo.js";

function git(dir: string, args: string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf-8" }).trim();
}

function initRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "utils-repo-"));
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.name", "Tester"]);
  git(dir, ["config", "user.email", "tester@example.com"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
  git(dir, ["config", "tag.gpgsign", "false"]);
  return dir;
}

describe("resolveRepo", () => {
  const originalCwd = process.cwd();
  let dir: string | undefined;

  afterEach(() => {
    process.chdir(originalCwd);
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
      dir = undefined;
    }
  });

  it("prefers the origin remote over package.json", () => {
    dir = initRepo();
    git(dir, [
      "remote",
      "add",
      "origin",
      "git@github.com:owner/remote-repo.git",
    ]);
    expect(resolveRepo(dir)).toEqual({ provider: "github", repo: "owner/remote-repo" });
  });

  it("falls back to package.json repository", () => {
    dir = initRepo();
    execFileSync("node", [
      "-e",
      `require("node:fs").writeFileSync(${JSON.stringify(join(dir, "package.json"))}, JSON.stringify({ repository: { url: "git+https://github.com/owner/pkg-repo.git" } }))`,
    ]);
    expect(resolveRepo(dir)).toEqual({ provider: "github", repo: "owner/pkg-repo" });
  });

  it("returns null when no repository can be resolved", () => {
    dir = initRepo();
    expect(resolveRepo(dir)).toBeNull();
  });
});
