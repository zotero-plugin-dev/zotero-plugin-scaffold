import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZoteroRunner } from "./zotero-runner.js";

const { findZoteroBinaryMock } = vi.hoisted(() => ({
  findZoteroBinaryMock: vi.fn(),
}));

vi.mock("./zotero/binary-locator.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./zotero/binary-locator.js")>();
  return {
    ...actual,
    findZoteroBinary: findZoteroBinaryMock,
  };
});

beforeEach(() => {
  findZoteroBinaryMock.mockReset();
});

describe("temporary plugin addon id mapping", () => {
  function makeRunner(list: { id: string; sourceDir: string }[]) {
    findZoteroBinaryMock.mockReturnValue({ path: "/fake/zotero" });
    return new ZoteroRunner({
      plugins: { list },
    });
  }

  it("reloads using the addon id reported by installTemporaryAddon", async () => {
    const runner = makeRunner([
      { id: "declared-id", sourceDir: "./relative-src" },
    ]);
    const installTemporaryAddon = vi.fn().mockResolvedValue({
      addon: { id: "manifest-id" },
    });
    const reloadAddon = vi.fn().mockResolvedValue(undefined);
    (runner as unknown as { remoteFirefox: unknown }).remoteFirefox = {
      installTemporaryAddon,
      reloadAddon,
    };

    await (runner as unknown as { installTemporaryPlugins: () => Promise<void> }).installTemporaryPlugins();
    const result = await runner.reloadTemporaryPluginBySourceDir("./relative-src");

    expect(installTemporaryAddon).toHaveBeenCalledWith(resolve("./relative-src"));
    expect(reloadAddon).toHaveBeenCalledWith("manifest-id");
    expect(result).toEqual({ sourceDir: "./relative-src", reloadError: undefined });
  });

  it("falls back to the declared plugin id when the plugin was not installed as temporary", async () => {
    const runner = makeRunner([
      { id: "declared-id", sourceDir: "./proxy-src" },
    ]);
    const reloadAddon = vi.fn().mockResolvedValue(undefined);
    (runner as unknown as { remoteFirefox: unknown }).remoteFirefox = { reloadAddon };

    const result = await runner.reloadTemporaryPluginBySourceDir("./proxy-src");

    expect(reloadAddon).toHaveBeenCalledWith("declared-id");
    expect(result).toEqual({ sourceDir: "./proxy-src", reloadError: undefined });
  });

  it("matches the declared plugin even when the caller spells sourceDir differently", async () => {
    const runner = makeRunner([
      { id: "declared-id", sourceDir: "./proxy-src" },
    ]);
    const reloadAddon = vi.fn().mockResolvedValue(undefined);
    (runner as unknown as { remoteFirefox: unknown }).remoteFirefox = { reloadAddon };

    const result = await runner.reloadTemporaryPluginBySourceDir("proxy-src");

    expect(reloadAddon).toHaveBeenCalledWith("declared-id");
    expect(result).toEqual({ sourceDir: "proxy-src", reloadError: undefined });
  });

  it("returns an error when neither an installed nor a declared id exists", async () => {
    const runner = makeRunner([]);
    const reloadAddon = vi.fn();
    (runner as unknown as { remoteFirefox: unknown }).remoteFirefox = { reloadAddon };

    const result = await runner.reloadTemporaryPluginBySourceDir("./unknown");

    expect(reloadAddon).not.toHaveBeenCalled();
    expect(result.reloadError).toBeInstanceOf(Error);
  });
});
