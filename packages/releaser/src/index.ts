import type { Command } from "@zotero-plugin/core";
import type { ReleaseContext, ReleaseProvider } from "./types.js";
import { bump } from "./bump.js";
import { getChangelog } from "./changelog.js";
import { githubProvider } from "./providers/github.js";

export const releaseProviders: ReleaseProvider[] = [githubProvider];

export interface Releaser extends Command {
  run: () => Promise<void>;
}

export async function createReleaser(ctx: ReleaseContext): Promise<Releaser> {
  return {
    run: () => release(ctx),
  };
}

/**
 * Runs release
 *
 * if is not CI，bump version, git add (package.json), git commit, git tag, git push;
 * if is CI, do not bump version, do not run git, create release (tag is `v${version}`) and upload xpi,
 *    then, create or update release (tag is "release"), update `update.json`.
 */
export async function release(ctx: ReleaseContext): Promise<void> {
  const startedAt = new Date();

  ctx.logger.debug(`Release config: ${ctx.config.release}`);

  await ctx.hooks.callHook("release:init", ctx);

  await bump(ctx);
  await ctx.hooks.callHook("release:push", ctx);

  ctx.changelog = await getChangelog(ctx);

  for (const provider of releaseProviders) {
    if (!provider.isEnabled(ctx))
      continue;

    ctx.logger.tip(`Releasing to ${provider.name}...`);
    await provider.run(ctx);
  }

  await ctx.hooks.callHook("release:done", ctx);
  ctx.logger.success(`Done in ${(Date.now() - startedAt.getTime()) / 1000} s.`);
}

export { bump } from "./bump.js";
export { SECTION_TITLES } from "./changelog.js";
export { releaseDefaults, releaseTransform } from "./config.js";
export { GitHub, githubProvider } from "./providers/github.js";
export type {
  GitHubConfig,
  ReleaseConfig,
  ReleaseContext,
  ReleaseHooks,
  ReleaseProvider,
  ResolvedReleaseConfig,
} from "./types.js";
export type { VersionBumpRelease } from "bumpp";
export type { GitCommit } from "tiny-conventional-commits-parser";
