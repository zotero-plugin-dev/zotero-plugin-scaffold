import type { ReleaseContext } from "../types.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { logger } from "@zotero-plugin/utils";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitHub } from "../providers/github.js";

interface ReleaseStub {
  id: number;
  draft: boolean;
  immutable?: boolean;
  tag_name?: string;
}

interface AssetStub {
  id: number;
  name: string;
}

interface FetchStubOptions {
  /** The release returned by the tag lookup, or undefined to simulate a 404. */
  releaseByTag?: ReleaseStub;
  /** Releases returned by `listReleases`, e.g. an unfinished draft. */
  releases?: ReleaseStub[];
  /** Assets returned by `listReleaseAssets`. */
  assets?: AssetStub[];
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function createFetchStub(options: FetchStubOptions = {}) {
  const calls: string[] = [];
  const created: Record<string, unknown>[] = [];
  const updated: Record<string, unknown>[] = [];
  const deleted: number[] = [];
  const uploaded: string[] = [];
  const uploads: { name: string; contentType: string | null; body: unknown }[] = [];

  const fetch = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    let inputUrl: string;
    if (typeof input === "string")
      inputUrl = input;
    else if (input instanceof URL)
      inputUrl = input.href;
    else
      inputUrl = input.url;
    const url = new URL(inputUrl);
    const method = init.method ?? "GET";
    const pathname = url.pathname;
    const isUpload = method === "POST" && /^\/repos\/[^/]+\/[^/]+\/releases\/\d+\/assets$/.test(pathname);
    const expectedHost = isUpload ? "uploads.github.com" : "api.github.com";
    if (url.hostname !== expectedHost)
      throw new Error(`Unexpected host: ${url.hostname}`);
    const body = typeof init.body === "string"
      ? JSON.parse(init.body) as Record<string, unknown>
      : undefined;

    const releasesPath = /^\/repos\/[^/]+\/[^/]+\/releases$/;

    if (method === "POST" && /^\/repos\/[^/]+\/[^/]+\/releases\/\d+\/assets$/.test(pathname)) {
      const name = url.searchParams.get("name") ?? "";
      calls.push(`upload:${name}`);
      uploaded.push(name);
      uploads.push({
        name,
        contentType: new Headers(init.headers).get("content-type"),
        body: init.body,
      });
      return jsonResponse({ id: 11, name }, 201);
    }

    const tagMatch = pathname.match(/^\/repos\/[^/]+\/[^/]+\/releases\/tags\/(.+)$/);
    if (method === "GET" && tagMatch) {
      if (options.releaseByTag)
        return jsonResponse(options.releaseByTag);
      return jsonResponse({ message: "Not Found" }, 404);
    }

    if (method === "GET" && releasesPath.test(pathname))
      return jsonResponse(options.releases ?? []);

    if (method === "GET" && /^\/repos\/[^/]+\/[^/]+\/releases\/\d+\/assets$/.test(pathname))
      return jsonResponse(options.assets ?? []);

    if (method === "POST" && releasesPath.test(pathname)) {
      const params = body ?? {};
      calls.push(`create:${String(params.tag_name)}:draft=${String(params.draft)}`);
      created.push(params);
      return jsonResponse({
        id: 10,
        tag_name: params.tag_name,
        draft: params.draft ?? false,
        prerelease: params.prerelease ?? false,
        immutable: false,
        assets: [],
      }, 201);
    }

    const releaseMatch = pathname.match(/^\/repos\/[^/]+\/[^/]+\/releases\/(\d+)$/);
    if (method === "PATCH" && releaseMatch) {
      const id = Number(releaseMatch[1]);
      const params = body ?? {};
      calls.push(`update:${id}:draft=${String(params.draft)}:prerelease=${String(params.prerelease)}`);
      updated.push({ ...params, release_id: id });
      return jsonResponse({
        id,
        draft: params.draft ?? false,
        prerelease: params.prerelease ?? false,
        immutable: params.draft === false,
        assets: [],
      });
    }

    const assetMatch = pathname.match(/^\/repos\/[^/]+\/[^/]+\/releases\/assets\/(\d+)$/);
    if (method === "DELETE" && assetMatch) {
      const id = Number(assetMatch[1]);
      calls.push(`delete-asset:${id}`);
      deleted.push(id);
      return new Response(null, { status: 204 });
    }

    throw new Error(`Unexpected request: ${method} ${url.href}`);
  });

  return {
    calls,
    created,
    deleted,
    fetch,
    updated,
    uploaded,
    uploads,
  };
}

const originalToken = process.env.GITHUB_TOKEN;
const tempDirs: string[] = [];

async function createReleaser(
  stub: ReturnType<typeof createFetchStub>,
  overrides: { version?: string } = {},
): Promise<GitHub> {
  vi.stubGlobal("fetch", stub.fetch);

  const dist = await mkdtemp(join(tmpdir(), "scaffold-releaser-"));
  tempDirs.push(dist);
  await writeFile(join(dist, "my-plugin.xpi"), "xpi");
  await writeFile(join(dist, "update.json"), "{}");
  await writeFile(join(dist, "update-beta.json"), "{}");

  const ctx = {
    version: overrides.version ?? "1.2.3",
    logger,
    config: {
      // tinyglobby requires POSIX separators in glob patterns on Windows.
      dist: dist.replaceAll("\\", "/"),
      xpiName: "my-plugin",
      release: {
        bumpp: { tag: "v%s" },
        github: {
          repository: "owner/repo",
          updater: "release",
          releaseNote: () => "changelog",
        },
      },
    },
  } as unknown as ReleaseContext;

  return new GitHub(ctx);
}

describe("releaser/github", () => {
  beforeEach(() => {
    process.env.GITHUB_TOKEN = "test-token";
    logger.setLogLevel("ERROR");
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
  });

  afterAll(() => {
    if (originalToken === undefined)
      delete process.env.GITHUB_TOKEN;
    else
      process.env.GITHUB_TOKEN = originalToken;
  });

  describe("uploadXPI", () => {
    it("creates a draft, uploads the XPI, then publishes the release", async () => {
      const stub = createFetchStub();
      const releaser = await createReleaser(stub);

      await releaser.uploadXPI();

      expect(stub.calls).toEqual([
        "create:v1.2.3:draft=true",
        "upload:my-plugin.xpi",
        "update:10:draft=false:prerelease=false",
      ]);
      expect(stub.created[0]).toEqual(expect.objectContaining({
        tag_name: "v1.2.3",
        draft: true,
        prerelease: false,
      }));
      expect(stub.updated[0]).toMatchObject({
        draft: false,
        make_latest: "true",
      });
    });

    it("does not mark a prerelease as latest", async () => {
      const stub = createFetchStub();
      const releaser = await createReleaser(stub, { version: "1.3.0-beta.1" });

      await releaser.uploadXPI();

      expect(stub.created[0]).toEqual(expect.objectContaining({
        prerelease: true,
        draft: true,
      }));
      expect(stub.updated[0]).toMatchObject({ make_latest: "false" });
    });

    it("reuses an unfinished draft release instead of creating a new one", async () => {
      const stub = createFetchStub({
        releases: [
          { id: 12, draft: true, tag_name: "v1.2.3" },
        ],
        assets: [
          { id: 13, name: "my-plugin.xpi" },
        ],
      });
      const releaser = await createReleaser(stub);

      await releaser.uploadXPI();

      expect(stub.created).toHaveLength(0);
      expect(stub.calls).toEqual([
        "delete-asset:13",
        "upload:my-plugin.xpi",
        "update:12:draft=false:prerelease=false",
      ]);
    });

    it("skips uploading when the published release already has the XPI", async () => {
      const stub = createFetchStub({
        releaseByTag: { id: 5, draft: false, immutable: true },
        assets: [
          { id: 6, name: "my-plugin.xpi" },
        ],
      });
      const releaser = await createReleaser(stub);

      await releaser.uploadXPI();

      expect(stub.calls).toEqual([]);
    });

    it("uploads to a mutable published release, e.g. released before enabling immutability", async () => {
      const stub = createFetchStub({
        releaseByTag: { id: 5, draft: false, immutable: false },
      });
      const releaser = await createReleaser(stub);

      await releaser.uploadXPI();

      expect(stub.calls).toEqual(["upload:my-plugin.xpi"]);
      expect(stub.created).toHaveLength(0);
    });

    it("throws when the immutable release has no XPI", async () => {
      const stub = createFetchStub({
        releaseByTag: { id: 5, draft: false, immutable: true },
      });
      const releaser = await createReleaser(stub);

      await expect(releaser.uploadXPI()).rejects.toThrow(/immutable release "v1.2.3"/);
      expect(stub.calls).toEqual([]);
    });
  });

  describe("refreshUpdateManifest", () => {
    it("creates the manifest release as a draft and publishes it after uploading", async () => {
      const stub = createFetchStub();
      const releaser = await createReleaser(stub);

      await releaser.refreshUpdateManifest();

      expect(stub.created[0]).toEqual(expect.objectContaining({
        tag_name: "release",
        draft: true,
        prerelease: true,
      }));
      expect(stub.calls.filter(call => call.startsWith("upload:")).sort()).toEqual([
        "upload:update-beta.json",
        "upload:update.json",
      ]);
      expect(stub.calls.at(-1)).toBe("update:10:draft=false:prerelease=true");
      for (const upload of stub.uploads) {
        expect(upload.contentType).toBe("application/json");
        expect(new TextDecoder().decode(upload.body as Uint8Array)).toBe("{}");
      }
    });

    it("replaces the manifests of a mutable manifest release", async () => {
      const stub = createFetchStub({
        releaseByTag: { id: 7, draft: false, immutable: false },
        assets: [
          { id: 8, name: "update.json" },
        ],
      });
      const releaser = await createReleaser(stub);

      await releaser.refreshUpdateManifest();

      expect(stub.deleted).toEqual([8]);
      expect(stub.uploaded).toHaveLength(2);
    });

    it("throws with a hint when the manifest release is immutable", async () => {
      const stub = createFetchStub({
        releaseByTag: { id: 7, draft: false, immutable: true },
      });
      const releaser = await createReleaser(stub);

      await expect(releaser.refreshUpdateManifest()).rejects.toThrow(/immutable release "release"/);
      expect(stub.deleted).toHaveLength(0);
      expect(stub.uploaded).toHaveLength(0);
    });
  });
});
