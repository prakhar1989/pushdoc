import { describe, expect, it } from "vitest";
import { slugifyHeading } from "./app/lib/outline.js";

describe("Markdown outline helpers", () => {
  it("slugifies headings with punctuation, spaces, and unicode cleanly", () => {
    expect(slugifyHeading("Architecture Overview")).toBe("architecture-overview");
    expect(slugifyHeading("1. API & Auth (v2)")).toBe("1-api-auth-v2");
    expect(slugifyHeading("  ---  ")).toBe("section");
    expect(slugifyHeading("Café & Résumé")).toBe("café-résumé");
  });
});
