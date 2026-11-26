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
  maxLen = 160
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

  const normalized = text
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();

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
    ? "PRIVATE DOCUMENT"
    : data.type === "html"
      ? "HTML PROTOTYPE"
      : "MARKDOWN DOC";

  const titleLines = wrapLines(data.title, 30, 3);
  const descLines = wrapLines(data.description, 56, 3);

  const titleSvg = titleLines
    .map(
      (line, idx) =>
        `<text x="108" y="${238 + idx * 60}" font-family="DejaVu Sans" font-weight="700" font-size="48" fill="#181715">${escapeXml(line)}</text>`
    )
    .join("\n    ");

  const descStartY = 238 + titleLines.length * 60 + 18;
  const descSvg = descLines
    .map(
      (line, idx) =>
        `<text x="108" y="${descStartY + idx * 34}" font-family="DejaVu Sans" font-weight="400" font-size="24" fill="#57544c">${escapeXml(line)}</text>`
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

  const badgeWidth = badgeLabel.length * 11.5 + 36;
  const badgeX = 1092 - badgeWidth;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bgGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#faf9f5"/>
      <stop offset="100%" stop-color="#f1efe6"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#bgGrad)"/>
  <rect x="56" y="48" width="1088" height="534" rx="24" fill="#ffffff" stroke="#e5e2d8" stroke-width="2"/>

  <!-- Top accent bar -->
  <rect x="56" y="48" width="1088" height="8" rx="4" fill="#1d5fa7"/>

  <!-- Brand mark -->
  <rect x="108" y="96" width="44" height="44" rx="11" fill="#1d5fa7"/>
  <path d="M122 108h10l6 6v14a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2v-18a2 2 0 0 1 2-2Z" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M130 124v-8m0 0-3.5 3.5M130 116l3.5 3.5" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
  <text x="166" y="126" font-family="DejaVu Sans" font-weight="700" font-size="24" fill="#181715">pushdoc.dev</text>

  <!-- Format pill -->
  <rect x="${badgeX}" y="98" width="${badgeWidth}" height="38" rx="19" fill="#eaf2fb"/>
  <text x="${badgeX + badgeWidth / 2}" y="123" text-anchor="middle" font-family="DejaVu Sans" font-weight="700" font-size="15" fill="#1d5fa7">${escapeXml(badgeLabel)}</text>

  <!-- Title & Excerpt -->
  ${titleSvg}
  ${descSvg}

  <!-- Footer divider -->
  <line x1="108" y1="504" x2="1092" y2="504" stroke="#e5e2d8" stroke-width="1.5"/>
  <text x="108" y="544" font-family="DejaVu Sans" font-weight="400" font-size="20" fill="#57544c">${escapeXml(footerLeft)}</text>
  <text x="1092" y="544" text-anchor="end" font-family="DejaVu Sans" font-weight="700" font-size="18" fill="#1d5fa7">${isPrivate ? "Private link" : "Open doc →"}</text>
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
