import type { ConfigTransform } from "@zotero-plugin/core";
import type { AllConfig, UserConfig } from "./types.js";
import { baseDefaults, buildDefaults, buildTransform, devServerDefaults } from "@zotero-plugin/core/config";
import { releaseDefaults, releaseTransform } from "@zotero-plugin/releaser/config";
import { testDefaults, testTransform } from "@zotero-plugin/tester/config";

/**
 * Default values of all command configs.
 */
export const defaults: AllConfig = {
  ...baseDefaults,
  ...buildDefaults,
  ...devServerDefaults,
  ...testDefaults,
  ...releaseDefaults,
};

/**
 * Configuration transforms injected into the engine.
 */
export const transforms: ConfigTransform<AllConfig>[] = [
  buildTransform,
  testTransform,
  releaseTransform,
];

/**
 * Helper for user define configuration.
 */
export function defineConfig(userConfig: UserConfig): UserConfig {
  return userConfig;
}
