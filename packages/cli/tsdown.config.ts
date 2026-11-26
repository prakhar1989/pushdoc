import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/cli.ts"],
  format: ["esm"],
  target: "node20",
  clean: true,
  deps: {
    alwaysBundle: [/^@artifacts\//],
    onlyBundle: false,
  },
  banner: {
    js: "#!/usr/bin/env node",
  },
});
