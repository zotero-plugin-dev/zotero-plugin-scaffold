import type { ResolvedRepo } from "@zotero-plugin/utils";
import type { GitCommit, Reference } from "tiny-conventional-commits-parser";
import type { ReleaseContext } from "./types.js";
import { execSync } from "node:child_process";
import { resolveRepo } from "@zotero-plugin/utils";
import { getCommits } from "tiny-conventional-commits-parser";

export const SECTION_TITLES = {
  breaking: "⚠️ Breaking Changes",
  features: "✨ New Features",
  fixes: "🩹 Fixes",
  others: "📦 Others",
} as const;

const SECTION_KEYS = [
  "breaking",
  "features",
  "fixes",
  "others",
] as const;
const FEATURE_TYPES = new Set(["feat", "add"]);
const FIX_TYPES = new Set(["fix", "change", "perf"]);

type SectionKey = typeof SECTION_KEYS[number];

/**
 * Resolves the tag before `currentTag`.
 *
 * A stable release skips over prerelease tags when looking for its previous
 * tag (v1.2.3 follows v1.2.2, not v1.2.3-beta.2), while a prerelease may
 * follow any tag. Throws when `currentTag` does not exist.
 */
export function resolvePreviousTag(currentTag: string): string | undefined {
  /**
   * Get all git tags
   *
   * @example
   *
   * ```bash
   * $ git tag -l --sort=v:refname
   * v2.0.9
   * v2.0.10
   * v2.0.11
   * v2.0.12
   * v2.0.13
   * v2.0.13-beta.1
   * v2.0.13-beta.2
   * v2.0.13-beta.3
   * v2.0.14
   * ```
   */
  const tags = execSync("git tag -l --sort=v:refname").toString().trim().split("\n").filter(Boolean);
  const currentTagIndex = tags.indexOf(currentTag);
  if (currentTagIndex === -1)
    throw new Error(`Tag "${currentTag}" not found.`);

  if (currentTagIndex === 0)
    return undefined;

  if (currentTag.includes("-"))
    return tags[currentTagIndex - 1];

  return tags.slice(0, currentTagIndex).findLast(tag => !tag.includes("-"));
}

/**
 * Gets the commits in the range from `previousTag` to `currentTag`,
 * excluding the tagged release commit itself.
 */
export function getGitCommits(previousTag: string | undefined, currentTag: string): GitCommit[] {
  return getCommits(previousTag, `${currentTag}^`);
}

function sectionOf(commit: GitCommit): SectionKey {
  if (commit.type === "remove" || commit.isBreaking)
    return "breaking";
  if (FEATURE_TYPES.has(commit.type))
    return "features";
  if (FIX_TYPES.has(commit.type))
    return "fixes";
  return "others";
}

function formatReference(reference: Reference, repo: ResolvedRepo | null): string {
  if (repo?.provider !== "github")
    return reference.value;

  const kind = reference.type === "pull-request"
    ? "pull"
    : "issues";
  return `[${reference.value}](https://github.com/${repo.repo}/${kind}/${reference.value.slice(1)})`;
}

function formatEntry(commit: GitCommit, repo: ResolvedRepo | null): string {
  const scope = commit.scope
    ? `**${commit.scope}:** `
    : "";
  let references: string;
  if (commit.references.length > 0) {
    references = commit.references.map(reference => formatReference(reference, repo)).join(", ");
  }
  else if (repo?.provider === "github") {
    references = `[${commit.shortHash}](https://github.com/${repo.repo}/commit/${commit.shortHash})`;
  }
  else {
    references = commit.shortHash;
  }

  const authors = commit.authors
    .map(author => author.name.trim())
    .filter(name => name && !name.includes("[bot]"));
  const by = authors.length > 0
    ? ` by ${authors.map(name => `@${name}`).join(", ")}`
    : "";

  return `- ${scope}${commit.description} (${references})${by}`;
}

/**
 * Renders commits into a four-section Markdown changelog:
 * Breaking Changes, New Features, Fixes, Others.
 */
export function getConventionalChangelog(commits: GitCommit[], previousTag?: string, currentTag?: string): string {
  if (commits.length === 0)
    return "";

  const repo = resolveRepo();
  const sections: Record<SectionKey, GitCommit[]> = {
    breaking: [],
    features: [],
    fixes: [],
    others: [],
  };

  for (const commit of commits)
    sections[sectionOf(commit)].push(commit);

  const parts: string[] = [];
  if (previousTag && currentTag && repo?.provider === "github")
    parts.push(`[compare changes](https://github.com/${repo.repo}/compare/${previousTag}...${currentTag})`);

  for (const key of SECTION_KEYS) {
    if (sections[key].length === 0)
      continue;
    const entries = sections[key].map(commit => formatEntry(commit, repo));
    parts.push(`### ${SECTION_TITLES[key]}\n\n${entries.join("\n")}`);
  }

  return parts.join("\n\n");
}

export async function getChangelog(ctx: ReleaseContext): Promise<string> {
  let changelog: string;
  const currentTag = ctx.tag ?? ctx.config.release.bumpp.tag.replaceAll("%s", ctx.version);
  const previousTag = resolvePreviousTag(currentTag);
  const rawCommits = getGitCommits(previousTag, currentTag);
  if (rawCommits.length === 0)
    return "_No significant changes._";

  const changelogConfig = ctx.config.release.changelog;
  if (typeof changelogConfig == "function") {
    changelog = changelogConfig(ctx, rawCommits);
  }
  else if (!!changelogConfig && typeof changelogConfig == "string") {
    changelog = execSync(changelogConfig).toString().trim();
  }
  else {
    changelog = getConventionalChangelog(rawCommits, previousTag, currentTag);
  }
  ctx.logger.debug(`Got changelog:\n${changelog}\n`);
  return changelog;
}
