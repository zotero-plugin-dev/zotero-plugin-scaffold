import { defineConfig } from "tsdown";

export default defineConfig({
  entry: [
    "./src/index.ts",
    "./src/vendor",
    "./src/cli.ts",
    "./src/test.ts",
    "./src/vitest.ts",
  ],
});
