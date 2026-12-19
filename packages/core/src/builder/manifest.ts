import type { BuilderContext, Manifest } from "../types.js";
import { existsSync } from "node:fs";
import { logger, outputJSON, readJSON } from "@zotero-plugin/utils";
import { toMerged } from "es-toolkit";

export default async function buildManifest(ctx: BuilderContext): Promise<void> {
  if (!ctx.config.build.makeManifest.enable)
    return;

  const { name, id, updateURL, dist } = ctx.config;
  const { version } = ctx;

  const manifestPath = `${dist}/addon/manifest.json`;
  const manifestExists = existsSync(manifestPath);
  const userData = manifestExists
    ? await readJSON<Partial<Manifest>>(manifestPath)
    : {};

  const template: Manifest = {
    ...(userData as Manifest),
    name: userData.name || name,
    version: userData.version || version,
    manifest_version: 2,
    applications: {
      zotero: {
        id,
        update_url: updateURL,
      },
    },
  };

  const data: Manifest = toMerged(userData, template);
  logger.debug(`manifest: ${JSON.stringify(data, null, 2)}`);

  await outputJSON(manifestPath, data);
}

// TODO: process i10n in manifest.json
export function locale(): void {
  //
}
