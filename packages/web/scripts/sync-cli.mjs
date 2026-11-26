import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const cliDist = resolve(__dirname, "../../cli/dist/cli.mjs");
const publicDest = resolve(__dirname, "../public/cli.mjs");

if (!existsSync(cliDist)) {
  console.error(
    `Expected built CLI at ${cliDist}. Run \`pnpm --filter @artifacts/cli build\` first.`
  );
  process.exit(1);
}

mkdirSync(dirname(publicDest), { recursive: true });
copyFileSync(cliDist, publicDest);
console.log(`Synced CLI bundle -> ${publicDest}`);
