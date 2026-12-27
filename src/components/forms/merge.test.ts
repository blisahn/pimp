import { expect, test } from "vitest";
import { mergeFields } from "./merge";

test("takes fresh values for fields the user did not touch", () => {
  const initial = { title: "Draft", notes: "Old", priority: "normal", due: null as string | null };
  const current = { title: "Final", notes: "Old", priority: "normal", due: null as string | null };
  const fresh = { title: "Draft", notes: "Added by assistant", priority: "high", due: "2027-02-01" };

  const result = mergeFields(initial, current, fresh);
  expect(result.conflicts).toEqual([]);
  expect(result.merged).toEqual({
    title: "Final",
    notes: "Added by assistant",
    priority: "high",
    due: "2027-02-01",
  });
});

test("reports conflicts when both changed the same field to different values", () => {
  const initial = { name: "Alpha", stage_id: 1, waiting: "Old", "value:1": "A" };
  const current = { name: "Alpha", stage_id: 2, waiting: "Mine", "value:1": "B" };
  const fresh = { name: "Alpha", stage_id: 3, waiting: "Theirs", "value:1": "B" };

  const result = mergeFields(initial, current, fresh);
  expect(result.conflicts).toEqual([
    { key: "stage_id", fresh: 3 },
    { key: "waiting", fresh: "Theirs" },
  ]);
  expect(result.merged).toEqual({
    name: "Alpha",
    stage_id: 2,
    waiting: "Mine",
    "value:1": "B",
  });
});

test("treats identical concurrent edits as non-conflicting", () => {
  const initial = { label: "Apply", verified: false };
  const current = { label: "Submit", verified: true };
  const fresh = { label: "Submit", verified: true };

  const result = mergeFields(initial, current, fresh);
  expect(result.conflicts).toEqual([]);
  expect(result.merged).toEqual({ label: "Submit", verified: true });
});

test("merges newly added keys from fresh when untouched by user", () => {
  const initial = { title: "Task", "project:1": "" } as Record<string, string | null>;
  const current = { title: "Task edited", "project:1": "" } as Record<string, string | null>;
  const fresh = { title: "Task", "project:1": "", "project:2": "New link note" } as Record<string, string | null>;

  const result = mergeFields(initial, current, fresh);
  expect(result.conflicts).toEqual([]);
  expect(result.merged).toEqual({
    title: "Task edited",
    "project:1": "",
    "project:2": "New link note",
  });
});

test("outer spaces alone are not a change", () => {
  expect(mergeFields({ notes: "Old " }, { notes: "Old" }, { notes: "New" }))
    .toEqual({ merged: { notes: "New" }, conflicts: [] });
});
