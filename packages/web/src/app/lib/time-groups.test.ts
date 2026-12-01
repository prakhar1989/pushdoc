import { describe, expect, it } from "vitest";
import { getTimeBucket, groupArtifactsByTime } from "./time-groups.js";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe("time-groups", () => {
  const now = new Date(2026, 10, 20, 15, 30, 0).getTime();

  it("classifies timestamps into Today, This Week, Last 30 Days, and Earlier", () => {
    expect(getTimeBucket(now - 2 * HOUR, now)).toBe("Today");
    expect(getTimeBucket(now - 2 * DAY, now)).toBe("This Week");
    expect(getTimeBucket(now - 12 * DAY, now)).toBe("Last 30 Days");
    expect(getTimeBucket(now - 45 * DAY, now)).toBe("Earlier");
  });

  it("groups items in canonical bucket order and omits empty buckets", () => {
    const items = [
      { id: "a", updatedAt: now - 1 * HOUR },
      { id: "b", updatedAt: now - 3 * HOUR },
      { id: "c", updatedAt: now - 14 * DAY },
      { id: "d", updatedAt: now - 60 * DAY },
    ];

    const groups = groupArtifactsByTime(items, now);
    expect(groups.map((g) => g.label)).toEqual([
      "Today",
      "Last 30 Days",
      "Earlier",
    ]);
    expect(groups[0]?.items.map((i) => i.id)).toEqual(["a", "b"]);
    expect(groups[1]?.items.map((i) => i.id)).toEqual(["c"]);
    expect(groups[2]?.items.map((i) => i.id)).toEqual(["d"]);
  });
});
