/**
 * The test API of scaffold, for test files that prefer an explicit import
 * over the vitest globals:
 *
 * ```ts
 * import { describe, expect, it } from "zotero-plugin-scaffold/test";
 * ```
 *
 * The zotero pool's bundler redirects this specifier to the shared vitest
 * runtime chunk at build time, so nothing of vitest is inlined into the test
 * bundles.
 */
export * from "vitest";
