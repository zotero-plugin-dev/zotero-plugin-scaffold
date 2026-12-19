import type { BaseConfig, BuildConfig, ConfigTransform, DevServerConfig, ResolvedBuildConfig } from "./types.js";
import { resolve } from "node:path";
import { logger, template, toArray } from "@zotero-plugin/utils";
import { mapValues } from "es-toolkit";
import { LOG_DIR } from "./constant.js";

export const baseDefaults: BaseConfig = {
  source: "src",
  watchIgnore: [],
  dist: ".scaffold/build",

  name: "",
  id: "",
  namespace: "",
  xpiName: "",
  xpiDownloadLink: "https://github.com/{{owner}}/{{repo}}/releases/download/v{{version}}/{{xpiName}}.xpi",
  updateURL: "https://github.com/{{owner}}/{{repo}}/releases/download/release/{{updateJson}}",

  lint: {},
  logLevel: "INFO",
};

export const buildDefaults: BuildConfig = {
  build: {
    assets: "addon/**/*.*",
    define: {},
    fluent: {
      prefixFluentMessages: true,
      prefixLocaleFiles: true,
      ignore: [],
      dts: "typings/i10n.d.ts",
    },
    prefs: {
      prefix: "",
      prefixPrefKeys: true,
      dts: "typings/prefs.d.ts",
    },
    esbuildOptions: [],
    makeManifest: {
      enable: true,
    },
    makeUpdateJson: {
      updates: [],
      hash: true,
    },
    hooks: {},
  },
};

export const devServerDefaults: DevServerConfig = {
  devServer: {
    devtools: true,
    startArgs: [],
    debugWindow: false,
    debugLog: true,
    debugLogDir: LOG_DIR,
    prefs: {},
    asProxy: false,
    prebuild: true,
    // keepProfileChanges: true,
    createProfileIfMissing: true,
    hooks: {},
  },
};

export const buildTransform: ConfigTransform<BuildConfig, ResolvedBuildConfig> = (config, templateData, pkgUser) => {
  if (!config.build)
    return;

  const { build } = config;

  // Keep `outfile` and `outdir` in `dist`, so that no build has to write to the
  // resolved configuration.
  const distAbsolute = resolve(config.dist);

  return {
    build: {
      ...build,
      assets: toArray(build.assets),
      define: mapValues(build.define, v => template(v, templateData)),
      prefs: {
        ...build.prefs,
        // Patch to maintain compatibility for zotero-plugin-template users
        prefix: build.prefs.prefix || pkgUser.config?.prefsPrefix || `extensions.${config.namespace}`,
      },
      esbuildOptions: build.esbuildOptions.map((option, i) => {
        const normalized = { ...option };
        if (normalized.outfile && !resolve(normalized.outfile).startsWith(distAbsolute)) {
          logger.debug(`'outfile' of esbuildOptions[${i}] is not in dist folder, it will be overwritten.`);
          normalized.outfile = `${config.dist}/${normalized.outfile}`;
        }
        if (normalized.outdir && !resolve(normalized.outdir).startsWith(distAbsolute)) {
          logger.debug(`'outdir' of esbuildOptions[${i}] is not in dist folder, it will be overwritten.`);
          normalized.outdir = `${config.dist}/${normalized.outdir}`;
        }
        return normalized;
      }),
    },
  };
};
