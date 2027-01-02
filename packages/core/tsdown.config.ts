import { defineConfig } from "tsdown";

export default defineConfig({
  entry: [
    "./src/index.ts",
    // Lightweight config parts for the configuration loader (`./config`)
    "./src/config.ts",
  ],
});
