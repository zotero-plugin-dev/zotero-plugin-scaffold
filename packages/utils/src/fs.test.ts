import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { outputFile, outputJSON, readJSON } from "./fs.js";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "zotero-plugin-utils-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("readJSON / outputJSON", () => {
  it("reads JSON with a generic result type", async () => {
    interface Data {
      name: string;
      count: number;
    }

    const path = join(dir, "data.json");
    await outputJSON(path, { name: "test", count: 1 });

    const data = await readJSON<Data>(path);
    expect(data.name).toBe("test");
    expect(data.count).toBe(1);
  });

  it("writes with two-space indentation by default", async () => {
    const path = join(dir, "data.json");
    await outputJSON(path, {
      a: 1,
      b: { c: 2 },
    });

    expect(await readFile(path, "utf-8")).toBe(
      "{\n  \"a\": 1,\n  \"b\": {\n    \"c\": 2\n  }\n}\n",
    );
  });
});

describe("outputFile", () => {
  it("creates parent directories and writes the file", async () => {
    const path = join(dir, "nested", "file.txt");
    await outputFile(path, "hello");

    expect(await readFile(path, "utf-8")).toBe("hello");
  });
});
