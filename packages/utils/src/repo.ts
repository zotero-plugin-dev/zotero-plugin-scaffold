import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

export interface ResolvedRepo {
  provider: "github" | null;
  repo: string;
}

export function parseRepoUrl(url?: string): {
  owner: string;
  repo: string;
  provider: "github" | null;
} {
  if (!url)
    throw new Error("Parse repository URL failed.");

  const value = url.trim();
  const shorthand = value.match(/^(?:github:)?([^/:]+)\/([^/:]+?)(?:\.git)?$/);
  if (shorthand) {
    const [, owner, repo] = shorthand;
    return { owner, repo, provider: "github" };
  }

  const match = value.match(/([\w.-]+\.com)[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/);
  if (!match)
    throw new Error("Parse repository URL failed.");

  const [, host, owner, repo] = match;
  return {
    owner,
    repo,
    provider: host.toLowerCase() === "github.com"
      ? "github"
      : null,
  };
}

/**
 * Resolves the repository used for links.
 * Prefers the `origin` remote, then falls back to `package.json#repository`.
 */
export function resolveRepo(cwd: string = process.cwd()): ResolvedRepo | null {
  try {
    const remote = execSync("git remote get-url origin", {
      cwd,
      stdio: ["ignore", "pipe", "ignore"],
    }).toString();
    const { owner, repo, provider } = parseRepoUrl(remote);
    return { provider, repo: `${owner}/${repo}` };
  }
  catch {}

  const pkgPath = join(cwd, "package.json");
  if (!existsSync(pkgPath))
    return null;

  const pkg = JSON.parse(readFileSync(pkgPath, "utf-8")) as {
    repository?: string | { url?: string };
  };
  const repository = typeof pkg.repository === "string"
    ? pkg.repository
    : pkg.repository?.url;
  if (!repository)
    return null;

  try {
    const { owner, repo, provider } = parseRepoUrl(repository);
    return { provider, repo: `${owner}/${repo}` };
  }
  catch {
    return null;
  }
}
