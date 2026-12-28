export type MergeValue = string | number | boolean | null;

export interface MergeConflict<K extends string = string> {
  key: K;
  fresh: MergeValue;
}

export interface MergeResult<T extends Record<string, MergeValue>> {
  merged: T;
  conflicts: MergeConflict<Extract<keyof T, string>>[];
}

// Forms trim text, but the stored text may have outer spaces.
function same(a: MergeValue, b: MergeValue) {
  return typeof a === "string" && typeof b === "string" ? a.trim() === b.trim() : a === b;
}

/**
 * Three-way merge between the opening values (`initial`), the user's edits (`current`),
 * and the latest saved values (`fresh`). Untouched fields take `fresh`; differing edits
 * on both sides are reported as conflicts while preserving `current` in `merged`.
 */
export function mergeFields<T extends Record<string, MergeValue>>(
  initial: T,
  current: T,
  fresh: T,
): MergeResult<T> {
  const keys = new Set([
    ...Object.keys(initial),
    ...Object.keys(current),
    ...Object.keys(fresh),
  ]);
  const merged: Record<string, MergeValue> = {};
  const conflicts: MergeConflict[] = [];

  for (const key of keys) {
    const initVal = initial[key] ?? null;
    const currVal = current[key] ?? null;
    const freshVal = fresh[key] ?? null;
    const userChanged = !same(currVal, initVal);
    const otherChanged = !same(freshVal, initVal);

    if (!userChanged) {
      merged[key] = freshVal;
    } else if (!otherChanged || same(currVal, freshVal)) {
      merged[key] = currVal;
    } else {
      merged[key] = currVal;
      conflicts.push({ key, fresh: freshVal });
    }
  }

  return {
    merged: merged as T,
    conflicts: conflicts as MergeConflict<Extract<keyof T, string>>[],
  };
}

export function mergeDeadline(
  initial: Record<string, MergeValue>,
  current: Record<string, MergeValue>,
  fresh: Record<string, MergeValue>,
) {
  const result = mergeFields(initial, current, fresh);
  const moment = ["date", "time", "zone"];
  const keys = [...moment, "verified"];
  const verifiesMerged = (record: Record<string, MergeValue>) =>
    record.verified === true && moment.every(key => result.merged[key] === record[key]);
  const mixed = result.merged.verified === true && !verifiesMerged(current) && !verifiesMerged(fresh);
  if (mixed || result.conflicts.some(({ key }) => keys.includes(key))) {
    // Resolving a conflict about the moment accepts one complete version of it.
    result.conflicts = [
      ...result.conflicts.filter(({ key }) => !keys.includes(key)),
      ...keys.map(key => ({ key, fresh: fresh[key] ?? null })),
    ];
  }
  return result;
}
