import type { ResolvedRepo } from "@zotero-plugin/utils";
import type { GitCommit } from "tiny-conventional-commits-parser";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { resolveRepo } from "@zotero-plugin/utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getConventionalChangelog,
  getGitCommits,
  resolvePreviousTag,
  SECTION_TITLES,
} from "./changelog.js";

const REPO = { provider: "github" as const, repo: "owner/repo" };

const resolveRepoMock = vi.hoisted(() => ({
  actual: undefined as typeof import("@zotero-plugin/utils").resolveRepo | undefined,
  fn: vi.fn(),
}));

vi.mock("@zotero-plugin/utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@zotero-plugin/utils")>();
  resolveRepoMock.actual = actual.resolveRepo;
  resolveRepoMock.fn.mockImplementation((cwd?: string) => actual.resolveRepo(cwd));
  return {
    ...actual,
    resolveRepo: resolveRepoMock.fn,
  };
});

function commit(overrides: Partial<GitCommit> = {}): GitCommit {
  const message = overrides.message ?? "feat: a feature";
  const description = overrides.description ?? message.replace(/^\w+(\([^)]*\))?!?: /, "");
  return {
    message,
    body: "",
    shortHash: "abc1234",
    data: "2026-01-01 00:00:00 +0000",
    isConventional: true,
    description,
    type: "feat",
    scope: "",
    references: [],
    authors: [
      { name: "northword", email: "northword@example.com" },
    ],
    isBreaking: false,
    ...overrides,
  };
}

function sections(markdown: string): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  const blocks = markdown.split(/^### /m).slice(1);
  for (const block of blocks) {
    const [title, ...rest] = block.split("\n");
    result[title.trim()] = rest.join("\n").split("\n").filter(line => line.startsWith("- "));
  }
  return result;
}

function git(dir: string, args: string[]): string {
  return execFileSync("git", args, { cwd: dir, encoding: "utf-8" }).trim();
}

function initRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "releaser-changelog-"));
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.name", "Tester"]);
  git(dir, ["config", "user.email", "tester@example.com"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
  git(dir, ["config", "tag.gpgsign", "false"]);
  return dir;
}

function addCommit(dir: string, message: string): void {
  execFileSync("git", [
    "commit",
    "--allow-empty",
    "-m",
    message,
  ], { cwd: dir });
}

describe("getConventionalChangelog", () => {
  let repo: ResolvedRepo | null = REPO;

  beforeEach(() => {
    repo = REPO;
    resolveRepoMock.fn.mockImplementation(() => repo);
  });

  afterEach(() => {
    resolveRepoMock.fn.mockImplementation((cwd?: string) => resolveRepoMock.actual!(cwd));
  });

  it("maps commits into the four sections in order without duplicates", () => {
    const commits = [
      commit({ message: "feat: new feature", description: "new feature", type: "feat" }),
      commit({ message: "add: another feature", description: "another feature", type: "add" }),
      commit({ message: "fix: a bug", description: "a bug", type: "fix" }),
      commit({ message: "change: changed", description: "changed", type: "change" }),
      commit({ message: "perf: faster", description: "faster", type: "perf" }),
      commit({ message: "remove: old api", description: "old api", type: "remove" }),
      commit({
        message: "feat!: breaking feature",
        description: "breaking feature",
        type: "feat",
        isBreaking: true,
      }),
      commit({
        message: "docs: breaking docs\n\nBREAKING CHANGE: api changed",
        description: "breaking docs",
        type: "docs",
        isBreaking: true,
      }),
      commit({ message: "docs: docs", description: "docs", type: "docs" }),
      commit({ message: "unknown: unknown type", description: "unknown type", type: "unknown" }),
      commit({
        message: "plain commit without type",
        description: "plain commit without type",
        type: "",
        isConventional: false,
      }),
    ];

    const md = getConventionalChangelog(commits);
    const grouped = sections(md);

    expect(Object.keys(grouped)).toEqual([
      SECTION_TITLES.breaking,
      SECTION_TITLES.features,
      SECTION_TITLES.fixes,
      SECTION_TITLES.others,
    ]);
    expect(grouped[SECTION_TITLES.breaking]).toHaveLength(3);
    expect(grouped[SECTION_TITLES.features]).toHaveLength(2);
    expect(grouped[SECTION_TITLES.fixes]).toHaveLength(3);
    expect(grouped[SECTION_TITLES.others]).toHaveLength(3);

    expect(grouped[SECTION_TITLES.breaking].join("\n")).toContain("old api");
    expect(grouped[SECTION_TITLES.breaking].join("\n")).toContain("breaking feature");
    expect(grouped[SECTION_TITLES.breaking].join("\n")).toContain("breaking docs");
    expect(grouped[SECTION_TITLES.features].join("\n")).not.toContain("breaking");
    expect(grouped[SECTION_TITLES.others].join("\n")).toContain("plain commit without type");
    expect(grouped[SECTION_TITLES.others].join("\n")).toContain("unknown type");
  });

  it("renders compare link, scopes, references and authors", () => {
    const commits = [
      commit({
        message: "feat(reader): add color tags (#123)",
        description: "add color tags",
        type: "feat",
        scope: "reader",
        shortHash: "abc1234",
        references: [
          { type: "pull-request", value: "#123" },
        ],
        authors: [
          { name: "northword", email: "northword@example.com" },
          { name: "Some One", email: "someone@example.com" },
          { name: "dependabot[bot]", email: "bot@example.com" },
        ],
      }),
      commit({
        message: "feat!: new api",
        description: "new api",
        type: "feat",
        shortHash: "ghi9012",
        isBreaking: true,
      }),
      commit({
        message: "fix: issue fix",
        description: "issue fix",
        type: "fix",
        shortHash: "def5678",
        references: [
          { type: "issue", value: "#42" },
        ],
      }),
    ];

    const md = getConventionalChangelog(commits, "v1.0.0", "v1.0.1");

    expect(md).toMatchInlineSnapshot(`
      "[compare changes](https://github.com/owner/repo/compare/v1.0.0...v1.0.1)

      ### ⚠️ Breaking Changes

      - new api ([ghi9012](https://github.com/owner/repo/commit/ghi9012)) by @northword

      ### ✨ New Features

      - **reader:** add color tags ([#123](https://github.com/owner/repo/pull/123)) by @northword, @Some One

      ### 🩹 Fixes

      - issue fix ([#42](https://github.com/owner/repo/issues/42)) by @northword"
    `);
  });

  it("omits the compare link without a previous tag", () => {
    const md = getConventionalChangelog([
      commit(),
    ], undefined, "v1.0.0");
    expect(md).not.toContain("compare changes");
    expect(md).toContain(`### ${SECTION_TITLES.features}`);
  });

  it("falls back to plain references when the repository is unknown or not GitHub", () => {
    const commits = [
      commit({
        message: "feat: add thing (#7)",
        description: "add thing",
        shortHash: "abc1234",
        references: [
          { type: "pull-request", value: "#7" },
        ],
      }),
      commit({
        message: "fix: bug",
        description: "bug",
        type: "fix",
        shortHash: "def5678",
      }),
    ];

    repo = null;
    const md = getConventionalChangelog(commits, "v1.0.0", "v1.0.1");

    expect(md).not.toContain("http");
    expect(md).toContain("- add thing (#7) by @northword");
    expect(md).toContain("- bug (def5678) by @northword");

    repo = { provider: null, repo: "owner/repo" };
    const nonGitHub = getConventionalChangelog(commits, "v1.0.0", "v1.0.1");
    expect(nonGitHub).not.toContain("http");
  });

  it("returns an empty string for no commits", () => {
    expect(getConventionalChangelog([])).toBe("");
  });
});

describe("resolvePreviousTag", () => {
  const originalCwd = process.cwd();
  let dir: string | undefined;

  afterEach(() => {
    process.chdir(originalCwd);
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
      dir = undefined;
    }
  });

  function setupTaggedHistory(): string {
    dir = initRepo();
    process.chdir(dir);
    addCommit(dir, "feat: root");
    git(dir, ["tag", "v1.0.0"]);
    addCommit(dir, "feat: beta feature");
    git(dir, ["tag", "v1.1.0-beta.1"]);
    addCommit(dir, "feat: stable feature");
    git(dir, ["tag", "v1.1.0"]);
    addCommit(dir, "feat: next beta");
    git(dir, ["tag", "v1.2.0-beta.1"]);
    addCommit(dir, "feat: next stable");
    git(dir, ["tag", "v1.2.0"]);
    return dir;
  }

  it("skips prereleases for a stable release", () => {
    setupTaggedHistory();
    expect(resolvePreviousTag("v1.2.0")).toBe("v1.1.0");
  });

  it("allows any tag as the previous tag for a prerelease", () => {
    dir = initRepo();
    process.chdir(dir);
    addCommit(dir, "feat: root");
    git(dir, ["tag", "v1.0.0"]);
    addCommit(dir, "feat: beta feature");
    git(dir, ["tag", "v1.1.0-beta.1"]);
    expect(resolvePreviousTag("v1.1.0-beta.1")).toBe("v1.0.0");
    addCommit(dir, "feat: stable feature");
    git(dir, ["tag", "v1.1.0"]);
    addCommit(dir, "feat: next beta");
    git(dir, ["tag", "v1.2.0-beta.1"]);
    expect(resolvePreviousTag("v1.2.0-beta.1")).toBe("v1.1.0-beta.1");
  });

  it("has no previous tag for the first tag", () => {
    setupTaggedHistory();
    expect(resolvePreviousTag("v1.0.0")).toBeUndefined();
  });

  it("throws for an unknown tag", () => {
    setupTaggedHistory();
    expect(() => resolvePreviousTag("v9.9.9")).toThrow(`Tag "v9.9.9" not found.`);
  });
});

describe("getGitCommits", () => {
  const originalCwd = process.cwd();
  let dir: string | undefined;

  afterEach(() => {
    process.chdir(originalCwd);
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
      dir = undefined;
    }
  });

  it("excludes the release commit at currentTag and keeps commits after the previous tag", () => {
    dir = initRepo();
    process.chdir(dir);
    addCommit(dir, "feat: initial");
    git(dir, ["tag", "v1.0.0"]);
    addCommit(dir, "fix: a bug");
    addCommit(dir, "chore(publish): release v1.0.1");
    git(dir, ["tag", "v1.0.1"]);

    const commits = getGitCommits("v1.0.0", "v1.0.1");
    expect(commits.map(c => c.message)).toEqual(["fix: a bug"]);
  });

  it("returns an empty list when the first tag points at the root commit", () => {
    dir = initRepo();
    process.chdir(dir);
    addCommit(dir, "feat: initial");
    git(dir, ["tag", "v1.0.0"]);

    expect(getGitCommits(undefined, "v1.0.0")).toEqual([]);
  });

  it("includes non-conventional commits", () => {
    dir = initRepo();
    process.chdir(dir);
    addCommit(dir, "feat: initial");
    git(dir, ["tag", "v1.0.0"]);
    addCommit(dir, "a plain non-conventional commit");
    addCommit(dir, "chore(publish): release v1.0.1");
    git(dir, ["tag", "v1.0.1"]);

    const commits = getGitCommits("v1.0.0", "v1.0.1");
    expect(commits).toHaveLength(1);
    expect(commits[0].isConventional).toBe(false);
    expect(commits[0].description).toBe("a plain non-conventional commit");
  });
});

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
