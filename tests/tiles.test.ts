import { describe, expect, it } from "vitest";
import { enlarge } from "@/lib/tiles";

/** A tile whose height rises 7 m per pixel eastward, from sea level. */
function slope() {
  const px = new Uint8ClampedArray(256 * 256 * 4);
  for (let i = 0; i < 256 * 256; i++) {
    const v = 32768 + (i % 256) * 7;
    px.set([v >> 8, v & 255, 0, 255], i * 4);
  }
  return px;
}
const height = (px: Uint8ClampedArray, x: number, y: number) => {
  const i = (y * 256 + x) * 4;
  return px[i] * 256 + px[i + 1] + px[i + 2] / 256 - 32768;
};

describe("fallback terrain tiles", () => {
  it("interpolates heights smoothly, even where the high byte changes", () => {
    const out = enlarge(slope(), 2, 1, 3);
    for (let x = 1; x < 256; x++) {
      const step = height(out, x, 100) - height(out, x - 1, 100);
      expect(step).toBeGreaterThan(1.7);
      expect(step).toBeLessThan(1.8);
    }
    // Part 1 of 4 starts a quarter of the way across.
    expect(height(out, 0, 0)).toBeCloseTo((64 + 0.125 - 0.5) * 7, 1);
  });
});
