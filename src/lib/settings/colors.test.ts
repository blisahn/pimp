import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

test("each light palette variable has a dark counterpart", () => {
  const css = readFileSync("src/index.css", "utf8");
  function palette(selector: string) {
    const block = css.split(selector + " {")[1]!.split("}")[0]!;
    return [...block.matchAll(/--([\w-]+):/g)].map(match => match[1]).filter(name => name !== "radius");
  }
  expect(palette(".dark")).toEqual(expect.arrayContaining(palette(":root")));
});

function luminance(hex: string) {
  const linear = (start: number) => {
    const value = parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(0) + 0.7152 * linear(2) + 0.0722 * linear(4);
}

test.each([":root", ".dark"])("project text and controls have sufficient contrast in %s", selector => {
  const block = readFileSync("src/index.css", "utf8").split(selector + " {")[1]!.split("}")[0]!;
  const colors = new Map([...block.matchAll(/--([\w-]+): #([a-f0-9]{6});/g)]
    .map(match => [match[1]!, luminance(match[2]!)]));

  function check(foreground: string, background: string, minimum = 4.5) {
    const a = colors.get(foreground)!;
    const b = colors.get(background)!;
    expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), foreground + " on " + background)
      .toBeGreaterThanOrEqual(minimum);
  }
  for (const surface of ["background", "card", "sidebar", "accent", "filter-selected"]) {
    for (const text of ["foreground", "muted-foreground", "progress-text", "berry", "amber", "pine", "violet"]) {
      check(text, surface);
    }
    check("primary", surface, 3);
  }
  for (const surface of ["background", "card", "sidebar"]) {
    for (const control of ["input", "card-hover", "drag-handle"]) check(control, surface, 3);
  }
  check("primary-foreground", "primary");
  check("hero-text", "hero");
  check("mint", "hero", 3);
  if (selector === ".dark") check("primary", "hero", 3);
  for (const stage of ["blue", "purple", "teal", "pink", "green"]) {
    check("stage-" + stage + "-text", "stage-" + stage);
  }
  check("amber", "stage-orange");
});
