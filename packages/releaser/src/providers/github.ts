import type { Logger } from "@zotero-plugin/utils";
import type { ReleaseContext, ReleaseProvider } from "../types.js";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import process from "node:process";
import { getMimeTypeByFileName } from "@zotero-plugin/utils";
import { glob, globSync } from "tinyglobby";
import { isEnabled } from "../config.js";

/**
 * The subset of the GitHub release object used by the releaser.
 */
interface GitHubRelease {
  id: number;
  draft: boolean;
  immutable?: boolean;
  tag_name?: string;
}

interface GitHubReleaseAsset {
  id: number;
  name: string;
}

interface CreateReleaseOptions {
  tag_name: string;
  name: string;
  body: string;
  prerelease: boolean;
}

interface GitHubRequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  /**
   * Request body. Serialized as JSON when `contentType` is `application/json`
   * (the default); otherwise passed as-is.
   */
  body?: BodyInit | Record<string, unknown>;
  /** Content-Type of `body`, defaults to `application/json`. */
  contentType?: string;
  /** Request timeout in milliseconds. */
  timeout?: number;
}

class GitHubApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "GitHubApiError";
    this.status = status;
  }
}

export class GitHub {
  private readonly token: string;

  constructor(protected ctx: ReleaseContext) {
    const token = process.env.GITHUB_TOKEN;
    if (!token)
      throw new Error("No GITHUB_TOKEN.");
    this.token = token;
  }

  get logger(): Logger {
    return this.ctx.logger;
  }

  async run(): Promise<void> {
    const { dist } = this.ctx.config;
    if (globSync(`${dist}/*.xpi`).length === 0)
      throw new Error("No xpi file found, are you sure you have run build?");

    this.logger.info("Uploading XPI to GitHub...");
    await this.uploadXPI();

    this.logger.info("Refreshing update manifest...");
    await this.refreshUpdateManifest();
  }

  /**
   * Create the release of the current version and upload the XPI.
   *
   * The release is created as a draft and published only after all assets are
   * uploaded, so that the process is compatible with
   * [immutable releases](https://docs.github.com/en/code-security/supply-chain-security/understanding-your-software-supply-chain/immutable-releases):
   * the assets of a published immutable release can neither be added nor deleted.
   *
   * @see https://docs.github.com/en/code-security/supply-chain-security/understanding-your-software-supply-chain/immutable-releases
   */
  async uploadXPI(): Promise<void> {
    const { dist, xpiName } = this.ctx.config;
    const { version } = this.ctx;
    const tag = this.versionTag;
    const assetName = `${xpiName}.xpi`;
    const assetPath = join(dist, assetName);

    let release = await this.findReleaseByTag(tag);

    if (release && !release.draft) {
      const publishedAssets = await this.listAssets(release.id);
      if (publishedAssets.some(asset => asset.name === assetName)) {
        this.logger.warn(`Release "${tag}" already contains "${assetName}", skip uploading the XPI.`);
        return;
      }

      if (release.immutable) {
        this.logger.error(`The release "${tag}" is immutable, so "${assetName}" cannot be uploaded to it.`);
        this.logImmutableHint();
        throw new Error(`Unable to upload "${assetName}" to the immutable release "${tag}".`);
      }
    }

    if (!release) {
      this.logger.debug(`Creating draft release "${tag}"...`);
      release = await this.createRelease({
        tag_name: tag,
        name: `Release v${version}`,
        body: this.ctx.config.release.github.releaseNote(this.ctx),
        prerelease: version.includes("-"),
      });
    }

    await this.replaceAsset(release.id, assetPath);

    if (release.draft) {
      this.logger.debug(`Publishing release "${tag}"...`);
      const published = await this.publishRelease(release.id, {
        prerelease: version.includes("-"),
        makeLatest: true,
      });
      if (published.immutable)
        this.logger.debug(`Release "${tag}" is immutable and covered by a release attestation.`);
    }
  }

  async getReleaseByTag(tag: string): Promise<GitHubRelease | undefined> {
    try {
      const release = await this.request<GitHubRelease>(
        `/releases/tags/${encodeURIComponent(tag)}`,
      );
      this.logger.debug(`Found release with tag "${tag}", id=${release.id}, immutable=${release.immutable}.`);
      return release;
    }
    catch (error) {
      if (error instanceof GitHubApiError && error.status === 404) {
        this.logger.debug(`Release with tag "${tag}" not found.`);
        return undefined;
      }
      throw error;
    }
  }

  /**
   * Find the release with the given tag, including drafts.
   *
   * `getReleaseByTag` does not return drafts, but a draft keeps the tag name it
   * will use once published, so it must be reused to retry a failed release.
   */
  async findReleaseByTag(tag: string): Promise<GitHubRelease | undefined> {
    const published = await this.getReleaseByTag(tag);
    if (published)
      return published;

    // Drafts are not returned by the tag endpoint, so scan the first page of
    // releases. This assumes a draft of a previous failed run is recent enough
    // to be on page 1; older drafts need manual cleanup.
    const releases = await this.request<GitHubRelease[]>("/releases?per_page=100");

    const draft = releases.find(release => release.draft && release.tag_name === tag);
    if (draft)
      this.logger.debug(`Found draft release with tag "${tag}", id=${draft.id}.`);

    return draft;
  }

  async createRelease(options: CreateReleaseOptions): Promise<GitHubRelease> {
    this.logger.debug("Creating release...");
    this.logger.debug(options);
    const release = await this.request<GitHubRelease>("/releases", {
      method: "POST",
      body: { ...options, draft: true },
    });
    this.logger.debug(`Create release "${release.tag_name}" success, id: ${release.id}.`);
    return release;
  }

  /**
   * Publish a draft release.
   *
   * For repositories with immutable releases enabled, the release becomes
   * immutable as soon as it is published, so all assets must be uploaded before.
   */
  async publishRelease(
    releaseID: number,
    options: { prerelease: boolean; makeLatest?: boolean },
  ): Promise<GitHubRelease> {
    const { prerelease, makeLatest = false } = options;
    this.logger.debug(`Publishing release ${releaseID} (prerelease=${prerelease}, makeLatest=${makeLatest})...`);
    const release = await this.request<GitHubRelease>(`/releases/${releaseID}`, {
      method: "PATCH",
      body: {
        draft: false,
        prerelease,
        // Drafts and prereleases cannot be marked as the latest release.
        ...(makeLatest && !prerelease
          ? { make_latest: "true" }
          : {}),
      },
    });
    this.logger.debug(`Publish release ${releaseID} success, immutable=${release.immutable}.`);
    return release;
  }

  async listAssets(releaseID: number): Promise<GitHubReleaseAsset[]> {
    return await this.request<GitHubReleaseAsset[]>(`/releases/${releaseID}/assets?per_page=100`);
  }

  /**
   * Upload an asset, replacing the asset with the same name if it exists.
   */
  async replaceAsset(releaseID: number, assetPath: string): Promise<void> {
    const assetName = basename(assetPath);
    const existing = (await this.listAssets(releaseID))
      .find(asset => asset.name === assetName);

    if (existing) {
      this.logger.debug(`Deleting existed asset "${assetName}" (id: ${existing.id}) in release ${releaseID}...`);
      await this.request<void>(`/releases/assets/${existing.id}`, { method: "DELETE" });
    }

    await this.uploadAsset(releaseID, assetPath);
  }

  async uploadAsset(releaseID: number, asset: string): Promise<{ id: number }> {
    const assetName = basename(asset);
    this.logger.debug(`Uploading ${assetName} to release ${releaseID}`);
    try {
      const uploaded = await this.request<GitHubReleaseAsset>(
        `/releases/${releaseID}/assets?name=${encodeURIComponent(assetName)}`,
        {
          method: "POST",
          contentType: getMimeTypeByFileName(asset) || "application/octet-stream",
          body: await readFile(asset),
          // Uploads can take longer than regular API requests.
          timeout: 300_000,
        },
      );
      this.logger.debug(`Upload "${uploaded.name}" success, assetId: ${uploaded.id}`);
      return uploaded;
    }
    catch (error) {
      if (error instanceof GitHubApiError && error.status === 422) {
        this.logger.error(`Uploading "${assetName}" to release ${releaseID} was rejected with status 422, the release may be immutable.`);
        this.logImmutableHint();
      }
      throw error;
    }
  }

  async refreshUpdateManifest(): Promise<void> {
    const updater = this.ctx.config.release.github.updater;
    if (!updater) {
      this.logger.debug(`Skip refresh update.json because release.github.updater = false`);
      return;
    }

    const { dist } = this.ctx.config;

    const manifests = (await glob(`${dist}/update*.json`))
      .map(p => basename(p));

    const release = await this.findReleaseByTag(updater);

    // Create the manifest release as a draft and publish it after the manifests
    // are uploaded, so that a failed upload does not leave an empty release.
    if (!release || release.draft) {
      const draft = release ?? await this.createRelease({
        tag_name: updater,
        name: "Release Manifest",
        body: this.manifestBody,
        prerelease: true,
      });

      for (const manifest of manifests)
        await this.replaceAsset(draft.id, join(dist, manifest));

      const published = await this.publishRelease(draft.id, { prerelease: true });

      if (published.immutable) {
        this.logger.warn(
          `The release "${updater}" was published as an immutable release, so \`update.json\` cannot be updated in it by the next release. `
          + `Create this release while immutable releases are disabled, then enable immutability.`,
        );
      }

      return;
    }

    if (release.immutable) {
      this.logger.error(`The release "${updater}" is immutable, so \`update.json\` cannot be uploaded to it.`);
      this.logImmutableHint();
      throw new Error(`Unable to update the immutable release "${updater}".`);
    }

    const existedAssets = await this.listAssets(release.id);

    for (const manifest of manifests) {
      const existedAsset = existedAssets.find(asset => asset.name === manifest);
      if (!existedAsset)
        continue;

      this.logger.debug(`Delete existed asset ${manifest} in release ${updater}`);
      await this.request<void>(`/releases/assets/${existedAsset.id}`, { method: "DELETE" });
    }

    for (const manifest of manifests)
      await this.uploadAsset(release.id, join(dist, manifest));

    await this.request<GitHubRelease>(`/releases/${release.id}`, {
      method: "PATCH",
      body: {
        name: "Release Manifest",
        body: this.manifestBody,
        prerelease: true,
        make_latest: "false",
      },
    });
  }

  private async request<T>(
    endpoint: string,
    { method = "GET", body, contentType = "application/json", timeout = 30_000 }: GitHubRequestOptions = {},
  ): Promise<T> {
    const url = `https://api.github.com/repos/${this.remote.owner}/${this.remote.repo}${endpoint}`;

    const headers = new Headers();
    headers.set("Authorization", `Bearer ${this.token}`);
    headers.set("Accept", "application/vnd.github+json");
    headers.set("X-GitHub-Api-Version", "2026-03-10");
    headers.set("User-Agent", "zotero-plugin-scaffold");

    let requestBody: BodyInit | undefined;
    if (body !== undefined) {
      headers.set("Content-Type", contentType);
      requestBody = contentType === "application/json"
        ? JSON.stringify(body)
        : body as BodyInit;
    }

    const response = await fetch(url, {
      method,
      headers,
      body: requestBody,
      signal: AbortSignal.timeout(timeout),
    });

    if (!response.ok) {
      const error = await response.json()
        .catch(() => undefined) as { message?: string } | undefined;
      throw new GitHubApiError(
        error?.message ?? `GitHub API request failed with status ${response.status}`,
        response.status,
      );
    }

    if (response.status === 204)
      return undefined as T;

    return await response.json() as T;
  }

  get remote(): {
    owner: string;
    repo: string;
  } {
    const [owner, repo] = this.ctx.config.release.github.repository.split("/");
    return {
      owner,
      repo,
    };
  }

  /**
   * The tag of the release of the current version, e.g. `v1.0.0`.
   */
  get versionTag(): string {
    return this.ctx.tag
      ?? this.ctx.config.release.bumpp.tag.replaceAll("%s", this.ctx.version);
  }

  get manifestBody(): string {
    return `This release is used to host \`update.json\`, please do not delete or modify it! \n Updated in UTC ${new Date().toISOString()} for version ${this.ctx.version}`;
  }

  /**
   * Explain how to handle immutable releases, called when an immutable release
   * blocks the current operation.
   */
  logImmutableHint(): void {
    this.logger.error(
      [
        "GitHub immutable releases cannot be changed after publication:",
        "assets can neither be added nor deleted, and tag names cannot be reused.",
        "Only releases published after immutable releases were enabled are affected,",
        "so releases created before enabling it can still be updated.",
        "",
        "To host update.json on a GitHub release, publish it once while immutable",
        "releases are disabled, then enable immutability.",
        "Alternatively, host update.json yourself and set `release.github.updater: false`.",
        "",
        "See https://docs.github.com/en/code-security/supply-chain-security/understanding-your-software-supply-chain/immutable-releases",
      ].join("\n"),
    );
  }
}

export const githubProvider: ReleaseProvider = {
  name: "github",
  isEnabled: ctx => isEnabled(ctx.config.release.github.enable),
  run: async (ctx) => {
    await new GitHub(ctx).run();
  },
};
