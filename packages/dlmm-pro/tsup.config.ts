import { defineConfig } from "tsup";

// One entry per component so each can be imported on its own, e.g. "@lpkit-sol/dlmm-pro/classify".
export default defineConfig({
  entry: {
    index: "src/index.ts",
    "classify/index": "src/classify/index.ts",
    "presets/index": "src/presets/index.ts",
    "token-compat/index": "src/token-compat/index.ts",
    "positions/index": "src/positions/index.ts",
  },
  format: ["esm", "cjs"],
  dts: true,
  clean: true,
  sourcemap: true,
});
