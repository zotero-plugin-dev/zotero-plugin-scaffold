// eslint.config.mjs
import antfu from "@antfu/eslint-config";

export default antfu({
  javascript: true,
  typescript: {
    overrides: {
      "e18e/prefer-static-regex": "off",
    },
  },
  stylistic: {
    semi: true,
    quotes: "double",
  },
  formatters: true,
  ignores: [
    // The tester plugin template (bootstrap.js, index.html, manifest.json) is
    // copied verbatim into the generated tester plugin and runs in Zotero's
    // privileged scope, where `Zotero`, `Components` and `Services` are host
    // globals.
    "packages/tester/src/template/**",
    // Zotero's bootstrap scope: `pref()` is defined by the host, and the files are
    // copied as assets rather than compiled.
    "e2e/fixture/static/**",
    "playground/static/**",
    "e2e/.tmp/**",
  ],
});
