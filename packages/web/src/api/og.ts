import { Resvg } from "@cf-wasm/resvg";
import { formatBytes, type ArtifactType } from "@artifacts/shared";
import regularFontDataUrl from "./fonts/DejaVuSans.ttf?inline";
import boldFontDataUrl from "./fonts/DejaVuSans-Bold.ttf?inline";

function decodeDataUrl(dataUrl: string): Uint8Array {
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx === -1) {
    throw new Error("Expected base64 data URL for bundled font");
  }
  const base64 = dataUrl.slice(commaIdx + 1);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

let cachedFonts: [Uint8Array, Uint8Array] | null = null;
function getFontBuffers(): [Uint8Array, Uint8Array] {
  if (!cachedFonts) {
    cachedFonts = [
      decodeDataUrl(regularFontDataUrl),
      decodeDataUrl(boldFontDataUrl),
    ];
  }
  return cachedFonts;
}

export function escapeXml(str: string): string {
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function extractSnippet(
  content: string,
  type: ArtifactType,
  maxLen = 160,
  title?: string
): string {
  let text = content;

  if (type === "html") {
    const metaMatch =
      text.match(
        /<meta\s+[^>]*name=["']description["'][^>]*content=["']([^"']+)["'][^>]*>/i
      ) ||
      text.match(
        /<meta\s+[^>]*content=["']([^"']+)["'][^>]*name=["']description["'][^>]*>/i
      );
    if (metaMatch?.[1]?.trim()) {
      text = metaMatch[1].trim();
    } else {
      text = text
        .replace(/<head[\s\S]*?<\/head>/gi, " ")
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ");
    }
  } else {
    text = text
      .replace(/^---[\s\S]*?---\s*/, "")
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/^#{1,6}\s+/gm, "")
      .replace(/^>\s?/gm, "")
      .replace(/[*_~]+/g, "")
      .replace(/<[^>]+>/g, " ");
  }

  let normalized = text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();

  if (title) {
    const cleanTitle = title.trim();
    if (
      cleanTitle.length > 0 &&
      normalized.toLowerCase().startsWith(cleanTitle.toLowerCase())
    ) {
      normalized = normalized
        .slice(cleanTitle.length)
        .replace(/^[\s:—–-]+/, "")
        .trim();
    }
  }

  if (!normalized) {
    return type === "html"
      ? "Interactive HTML prototype published on Pushdoc."
      : "Markdown document published on Pushdoc.";
  }

  if (normalized.length <= maxLen) return normalized;
  const cut = normalized.slice(0, maxLen - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > maxLen * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

export function wrapLines(
  text: string,
  maxCharsPerLine: number,
  maxLines: number
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];

  const lines: string[] = [];
  let current = "";

  for (let i = 0; i < words.length; i++) {
    let word = words[i];
    if (word.length > maxCharsPerLine) {
      word = `${word.slice(0, maxCharsPerLine - 1)}…`;
    }

    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
    } else {
      lines.push(current);
      if (lines.length === maxLines) {
        const last = lines[maxLines - 1];
        lines[maxLines - 1] =
          last.length >= maxCharsPerLine
            ? `${last.slice(0, maxCharsPerLine - 1)}…`
            : `${last}…`;
        return lines;
      }
      current = word;
    }
  }

  if (current) {
    lines.push(current);
  }
  return lines.slice(0, maxLines);
}

export interface OgCardData {
  title: string;
  description: string;
  type: ArtifactType | "private";
  authorName?: string | null;
  sizeBytes?: number;
  updatedAt?: number;
}

export function buildOgSvg(data: OgCardData): string {
  const isPrivate = data.type === "private";
  const badgeLabel = isPrivate
    ? "PRIVATE"
    : data.type === "html"
      ? "HTML PROTOTYPE"
      : "MARKDOWN";

  const titleLines = wrapLines(data.title, 31, 3);
  const descLines = wrapLines(data.description, 58, 3);

  const titleStartY = titleLines.length === 1 ? 236 : 216;
  const titleSvg = titleLines
    .map(
      (line, idx) =>
        `<text x="72" y="${titleStartY + idx * 62}" font-family="DejaVu Sans" font-weight="700" font-size="50" fill="#181715">${escapeXml(line)}</text>`
    )
    .join("\n    ");

  const descStartY = titleStartY + titleLines.length * 62 + 20;
  const descSvg = descLines
    .map(
      (line, idx) =>
        `<text x="72" y="${descStartY + idx * 36}" font-family="DejaVu Sans" font-weight="400" font-size="25" fill="#57544c">${escapeXml(line)}</text>`
    )
    .join("\n    ");

  const metaParts: string[] = [];
  if (data.authorName) metaParts.push(`By ${data.authorName}`);
  if (typeof data.sizeBytes === "number") metaParts.push(formatBytes(data.sizeBytes));
  if (typeof data.updatedAt === "number") {
    const formatted = new Date(data.updatedAt).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    });
    metaParts.push(formatted);
  }
  const footerLeft =
    metaParts.length > 0 ? metaParts.join("  ·  ") : "Shared via Pushdoc";

  const badgeWidth = badgeLabel.length * 12 + 40;
  const badgeX = 1128 - badgeWidth;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="headerGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#1d5fa7"/>
      <stop offset="100%" stop-color="#15477e"/>
    </linearGradient>
    <pattern id="paperDots" width="28" height="28" patternUnits="userSpaceOnUse">
      <circle cx="14" cy="14" r="1.2" fill="#e2ded2"/>
    </pattern>
  </defs>

  <!-- Full-bleed warm paper canvas -->
  <rect width="1200" height="630" fill="#faf9f5"/>
  <rect y="124" width="1200" height="422" fill="url(#paperDots)"/>

  <!-- Pushdoc cobalt header band -->
  <rect width="1200" height="124" fill="url(#headerGrad)"/>

  <!-- Exact Pushdoc folded-doc + upload arrow mark -->
  <g transform="translate(72, 34)">
    <rect width="56" height="56" rx="14" fill="#ffffff" fill-opacity="0.16" stroke="#ffffff" stroke-opacity="0.28" stroke-width="1.5"/>
    <path d="M19.25 14.25h12.2l7.8 7.8v17.2a2.5 2.5 0 0 1-2.5 2.5h-17.5a2.5 2.5 0 0 1-2.5-2.5v-22.5a2.5 2.5 0 0 1 2.5-2.5Z" fill="none" stroke="#ffffff" stroke-width="3.2" stroke-linejoin="round"/>
    <path d="M31.05 14.25v7.3a1 1 0 0 0 1 1h7.2" fill="none" stroke="#ffffff" stroke-width="2.9" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M28 35.4v-9.8m0 0-4.1 4.1M28 25.6l4.1 4.1" fill="none" stroke="#ffffff" stroke-width="3.3" stroke-linecap="round" stroke-linejoin="round"/>
  </g>
  <text x="146" y="73" font-family="DejaVu Sans" font-weight="700" font-size="34" fill="#ffffff">pushdoc</text>

  <!-- Format badge -->
  <rect x="${badgeX}" y="41" width="${badgeWidth}" height="42" rx="21" fill="#ffffff" fill-opacity="0.18" stroke="#ffffff" stroke-opacity="0.32" stroke-width="1.5"/>
  <text x="${badgeX + badgeWidth / 2}" y="68" text-anchor="middle" font-family="DejaVu Sans" font-weight="700" font-size="16" fill="#ffffff">${escapeXml(badgeLabel)}</text>

  <!-- Title & Excerpt -->
  ${titleSvg}
  ${descSvg}

  <!-- Bottom metadata bar -->
  <rect y="546" width="1200" height="84" fill="#f3f1ea"/>
  <line x1="0" y1="546" x2="1200" y2="546" stroke="#e5e2d8" stroke-width="2"/>
  <text x="72" y="596" font-family="DejaVu Sans" font-weight="400" font-size="22" fill="#57544c">${escapeXml(footerLeft)}</text>
  <text x="1128" y="596" text-anchor="end" font-family="DejaVu Sans" font-weight="700" font-size="22" fill="#1d5fa7">${isPrivate ? "pushdoc.dev · Private" : "pushdoc.dev →"}</text>
</svg>`;
}

export async function renderOgPng(data: OgCardData): Promise<Uint8Array> {
  const svg = buildOgSvg(data);
  const resvg = await Resvg.async(svg, {
    font: {
      fontBuffers: getFontBuffers(),
      defaultFontFamily: "DejaVu Sans",
      loadSystemFonts: false,
    },
  });
  return resvg.render().asPng();
}

export function injectOgMeta(
  html: string,
  meta: {
    title: string;
    description: string;
    url: string;
    imageUrl: string;
  }
): string {
  const safeTitle = escapeXml(meta.title);
  const safeDesc = escapeXml(meta.description);
  const safeUrl = escapeXml(meta.url);
  const safeImg = escapeXml(meta.imageUrl);

  const ogBlock = [
    `<meta property="og:type" content="article" />`,
    `<meta property="og:site_name" content="Pushdoc" />`,
    `<meta property="og:title" content="${safeTitle}" />`,
    `<meta property="og:description" content="${safeDesc}" />`,
    `<meta property="og:url" content="${safeUrl}" />`,
    `<meta property="og:image" content="${safeImg}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:type" content="image/png" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${safeTitle}" />`,
    `<meta name="twitter:description" content="${safeDesc}" />`,
    `<meta name="twitter:image" content="${safeImg}" />`,
  ].join("\n    ");

  let updated = html.replace(
    /<title>[\s\S]*?<\/title>/i,
    `<title>${safeTitle} — Pushdoc</title>`
  );
  updated = updated.replace(
    /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i,
    `<meta name="description" content="${safeDesc}" />`
  );
  return updated.replace("</head>", `    ${ogBlock}\n  </head>`);
}
