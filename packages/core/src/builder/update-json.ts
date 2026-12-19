import type { BuilderContext, Manifest, UpdateJSON } from "../types.js";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { logger, outputJSON, readJSON } from "@zotero-plugin/utils";

export function generateHash(
  filePath: string,
  algorithm: "sha256" | "sha512" | string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash(algorithm);
    const stream = createReadStream(filePath);

    stream.on("data", (data) => {
      hash.update(data);
    });

    stream.on("end", () => {
      const fileHash = hash.digest("hex");
      resolve(`${algorithm}:${fileHash}`);
    });

    stream.on("error", (error) => {
      reject(error);
    });
  });
}

export function generateHashSync(
  filePath: string,
  algorithm: "sha256" | "sha512" | string,
): string {
  const data = readFileSync(filePath);
  const hash = createHash(algorithm).update(data).digest("hex");
  return `${algorithm}:${hash}`;
}

export default async function buildUpdateJson(ctx: BuilderContext): Promise<void> {
  const { dist, xpiName, id, xpiDownloadLink, build } = ctx.config;
  const { version } = ctx;

  const manifest = await readJSON<Manifest>(`${dist}/addon/manifest.json`);
  const min = manifest.applications?.zotero?.strict_min_version;
  const max = manifest.applications?.zotero?.strict_max_version;

  const updateHash = await generateHash(`${dist}/${xpiName}.xpi`, "sha512");

  const data: UpdateJSON = {
    addons: {
      [id]: {
        updates: [
          ...build.makeUpdateJson.updates,
          {
            version,
            update_link: xpiDownloadLink,
            ...(build.makeUpdateJson.hash && {
              update_hash: updateHash,
            }),
            applications: {
              zotero: {
                ...(min && { strict_min_version: min }),
                ...(max && { strict_max_version: max }),
              },
            },
          },
        ],
      },
    },
  };

  await outputJSON(`${dist}/update-beta.json`, data);
  if (!ctx.templateData.isPreRelease)
    await outputJSON(`${dist}/update.json`, data);

  logger.debug(
    `Prepare Update.json for ${
      ctx.templateData.isPreRelease
        ? "\u001B[31m Prerelease \u001B[0m"
        : "\u001B[32m Release \u001B[0m"
    }`,
  );
}
