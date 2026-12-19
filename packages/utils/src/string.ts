import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

export function dateFormat(fmt: string, date: Date): string {
  let ret;
  const opt: { [key: string]: string } = {
    "Y+": date.getFullYear().toString(),
    "m+": (date.getMonth() + 1).toString(),
    "d+": date.getDate().toString(),
    "H+": date.getHours().toString(),
    "M+": date.getMinutes().toString(),
    "S+": date.getSeconds().toString(),
  };
  for (const k in opt) {
    ret = new RegExp(`(${k})`).exec(fmt);
    if (ret) {
      fmt = fmt.replace(
        ret[1],
        ret[1].length === 1
          ? opt[k]
          : opt[k].padStart(ret[1].length, "0"),
      );
    }
  }
  return fmt;
}

export function toArray<T>(value: T | T[]): T[] {
  return Array.isArray(value)
    ? value
    : [value];
}

/**
 * template is used to replace data by name in template strings.
 * The default expression looks for {{name}} to identify names.
 *
 * Ex. template('Hello, {{name}}', { name: 'ray' })
 * Ex. template('Hello, <name>', { name: 'ray' }, /<(.+?)>/g)
 *
 * @see https://github.com/sodiray/radash/blob/069b26cdd7d62e6ac16a0ad3baa1c9abcca420bc/src/string.ts#L111-L126
 */
export function template(str: string, data: Record<string, any>, regex: RegExp = /\{\{(.+?)\}\}/g): string {
  return [
    ...str.matchAll(regex),
  ].reduce((acc, match) => {
    return acc.replace(match[0], data[match[1]]);
  }, str);
}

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
