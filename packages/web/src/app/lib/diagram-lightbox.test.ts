import { describe, expect, it } from "vitest";
import { computeFit } from "./diagram-lightbox.js";

describe("computeFit", () => {
  it("shrinks a wide diagram to fit the viewport width and centers it", () => {
    const fit = computeFit({ width: 2000, height: 500 }, { width: 1000, height: 800 }, 0);
    expect(fit.scale).toBeCloseTo(0.5);
    expect(fit.x).toBeCloseTo(0);
    expect(fit.y).toBeCloseTo((800 - 250) / 2);
  });

  it("is limited by height for tall diagrams", () => {
    const fit = computeFit({ width: 400, height: 3000 }, { width: 1000, height: 800 }, 50);
    expect(fit.scale).toBeCloseTo(700 / 3000);
    expect(fit.x).toBeCloseTo((1000 - 400 * fit.scale) / 2);
  });

  it("caps upscaling of tiny diagrams", () => {
    const fit = computeFit({ width: 50, height: 50 }, { width: 1000, height: 800 }, 0);
    expect(fit.scale).toBeLessThanOrEqual(2.5);
  });
});
