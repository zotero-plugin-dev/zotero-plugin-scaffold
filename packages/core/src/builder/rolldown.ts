import type { DeepReadonly } from "@zotero-plugin/utils";
import type { RolldownOptions } from "rolldown";
import type { BundleItem } from "../types.js";
import { resolve } from "node:path";
import process from "node:process";
import { rolldown } from "rolldown";

export function resolveConfig(dist: string, configs: readonly BundleItem[]): RolldownOptions[] {
  const distAbsolute = resolve(dist);

  // ensure output.file and output.dir are in dist folder
  return configs.map((config) => {
    // Extract config fields from new format with proper typing
    const { input, minify, rolldown: rolldownInputConfig } = config;

    // Normalize output directory path
    const outputDir = `${dist}/addon`;
    const resolvedDir = resolve(outputDir).startsWith(distAbsolute)
      ? outputDir
      : `${dist}/${outputDir}`;

    return {
      ...rolldownInputConfig,
      input,
      transform: {
        ...rolldownInputConfig?.transform,
        target: "firefox140",
        define: {
          __env__: `"${process.env.NODE_ENV || "production"}"`,
          ...(rolldownInputConfig?.transform?.define),
        },
      },
      output: {
        dir: resolvedDir,
        format: "iife",
        // format: "esm",
        // Since the Zotero sandbox environment does not support loading subpackages,
        // we hope to output a single file
        // Error: export declarations may only appear at top level of a module
        // codeSplitting: false,
        minify,
      },
    };
  });
}

export default async function rolldownBuild(
  dist: string,
  bundleConfigs: DeepReadonly<BundleItem> | readonly DeepReadonly<BundleItem>[],
): Promise<void> {
  // The resolved config is deeply readonly; the bundler only reads it, so the
  // cast is safe.
  const configs = (Array.isArray(bundleConfigs)
    ? [...bundleConfigs]
    : [bundleConfigs]) as readonly BundleItem[];

  if (configs.length === 0)
    return;

  const options = resolveConfig(dist, configs);

  await Promise.all(
    options.map(async (rolldownOption) => {
      const { output, ...inputOptions } = rolldownOption;
      const bundle = await rolldown(inputOptions);
      if (output) {
        const outputConfig = Array.isArray(output)
          ? output
          : [output];
        await bundle.write(outputConfig[0]);
      }
      await bundle.close();
    }),
  );
}
