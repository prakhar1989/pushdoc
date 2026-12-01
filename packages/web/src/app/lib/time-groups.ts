export type TimeBucket = "Today" | "This Week" | "Last 30 Days" | "Earlier";

export interface ArtifactTimeGroup<T> {
  label: TimeBucket;
  items: T[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function getTimeBucket(
  timestampMs: number,
  now = Date.now()
): TimeBucket {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);

  if (timestampMs >= startOfToday.getTime()) {
    return "Today";
  }

  const diffMs = Math.max(0, now - timestampMs);
  if (diffMs < 7 * DAY_MS) {
    return "This Week";
  }
  if (diffMs < 30 * DAY_MS) {
    return "Last 30 Days";
  }
  return "Earlier";
}

const BUCKET_ORDER: readonly TimeBucket[] = [
  "Today",
  "This Week",
  "Last 30 Days",
  "Earlier",
];

export function groupArtifactsByTime<T extends { updatedAt: number }>(
  items: readonly T[],
  now = Date.now()
): ArtifactTimeGroup<T>[] {
  const buckets = new Map<TimeBucket, T[]>();

  for (const item of items) {
    const label = getTimeBucket(item.updatedAt, now);
    const list = buckets.get(label);
    if (list) {
      list.push(item);
    } else {
      buckets.set(label, [item]);
    }
  }

  const groups: ArtifactTimeGroup<T>[] = [];
  for (const label of BUCKET_ORDER) {
    const list = buckets.get(label);
    if (list && list.length > 0) {
      groups.push({ label, items: list });
    }
  }
  return groups;
}
