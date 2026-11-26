export interface OutlineHeading {
  id: string;
  text: string;
  level: number;
}

export function slugifyHeading(text: string): string {
  const slug = text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || "section";
}

/**
 * Extracts h1–h4 headings from a rendered Markdown container, assigns unique
 * anchor IDs in-place, and returns the flat outline list.
 */
export function extractOutlineHeadings(container: HTMLElement): OutlineHeading[] {
  const nodes = Array.from(
    container.querySelectorAll<HTMLElement>("h1, h2, h3, h4")
  );
  const usedIds = new Set<string>();
  const headings: OutlineHeading[] = [];

  for (const el of nodes) {
    const text = (el.textContent ?? "").trim();
    if (!text) continue;

    const base = slugifyHeading(text);
    let id = base;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${base}-${suffix++}`;
    }
    usedIds.add(id);
    el.id = id;

    const level = Number(el.tagName.slice(1)) || 2;
    headings.push({ id, text, level });
  }

  return headings;
}
