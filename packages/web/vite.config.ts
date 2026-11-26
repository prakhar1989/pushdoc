import { cloudflare } from "@cloudflare/vite-plugin";
import solid from "@solidjs/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";

// Preload the hashed latin subset of the primary UI font so text renders in
// the right face without waiting for CSS parsing to discover it.
const PRELOAD_FONT_PATTERNS = [/instrument-sans-latin-wght-normal.*\.woff2$/];

function preloadFonts(): Plugin {
  return {
    name: "pushdoc:preload-fonts",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        if (!ctx.bundle) return [];
        return Object.values(ctx.bundle)
          .filter(
            (chunk) =>
              chunk.type === "asset" &&
              PRELOAD_FONT_PATTERNS.some((re) => re.test(chunk.fileName))
          )
          .map((chunk) => ({
            tag: "link",
            attrs: {
              rel: "preload",
              href: `/${chunk.fileName}`,
              as: "font",
              type: "font/woff2",
              crossorigin: "",
            },
            injectTo: "head" as const,
          }));
      },
    },
  };
}

const isVitest = Boolean(process.env.VITEST);

export default defineConfig({
  plugins: [
    tailwindcss(),
    solid(),
    ...(isVitest ? [] : [cloudflare()]),
    preloadFonts(),
  ],
  optimizeDeps: {
    exclude: ["@ui-sdk/core"],
  },
  server: {
    port: 5173,
  },
});
