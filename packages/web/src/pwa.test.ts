import { describe, expect, it } from "vitest";
import indexHtml from "../index.html?raw";
import headersFile from "../public/_headers?raw";
import faviconSvg from "../public/favicon.svg?raw";
import manifestRaw from "../public/manifest.webmanifest?raw";
import { THEME_COLORS } from "./app/lib/theme.js";

interface ManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose?: string;
}

interface WebAppManifest {
  id: string;
  name: string;
  short_name: string;
  description: string;
  start_url: string;
  scope: string;
  display: string;
  background_color: string;
  theme_color: string;
  icons: ManifestIcon[];
}

describe("PWA manifest & home screen metadata", () => {
  const manifest = JSON.parse(manifestRaw) as WebAppManifest;

  it("defines required standalone installability fields", () => {
    expect(manifest.id).toBe("/");
    expect(manifest.name).toBe("Pushdoc");
    expect(manifest.short_name).toBe("Pushdoc");
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.display).toBe("standalone");
    expect(manifest.background_color).toBe(THEME_COLORS.light);
    expect(manifest.theme_color).toBe(THEME_COLORS.light);
  });

  it("declares separate 192px and 512px any + maskable PNG icons", () => {
    const byKey = new Map(
      manifest.icons.map((icon) => [`${icon.sizes}:${icon.purpose ?? ""}`, icon])
    );

    expect(byKey.get("192x192:any")?.src).toBe("/icons/icon-192.png");
    expect(byKey.get("512x512:any")?.src).toBe("/icons/icon-512.png");
    expect(byKey.get("192x192:maskable")?.src).toBe("/icons/icon-maskable-192.png");
    expect(byKey.get("512x512:maskable")?.src).toBe("/icons/icon-maskable-512.png");

    for (const icon of manifest.icons) {
      expect(icon.type).toBe("image/png");
    }
  });

  it("links the manifest, icons, and mobile standalone meta tags in index.html", () => {
    expect(indexHtml).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(indexHtml).toContain('<link rel="icon" type="image/svg+xml" href="/favicon.svg" />');
    expect(indexHtml).toContain(
      '<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />'
    );
    expect(indexHtml).toContain('<meta name="apple-mobile-web-app-capable" content="yes" />');
    expect(indexHtml).toContain('<meta name="apple-mobile-web-app-title" content="Pushdoc" />');
    expect(indexHtml).toContain(`<meta name="theme-color" content="${THEME_COLORS.light}" />`);
    expect(indexHtml).toContain("viewport-fit=cover");
    expect(indexHtml).toContain(THEME_COLORS.dark);
  });

  it("sets manifest MIME type in _headers and ships a valid SVG favicon", () => {
    expect(headersFile).toContain("/manifest.webmanifest");
    expect(headersFile).toContain("Content-Type: application/manifest+json; charset=utf-8");
    expect(faviconSvg).toContain("<svg");
    expect(faviconSvg).toContain("#1d5fa7");
  });
});
