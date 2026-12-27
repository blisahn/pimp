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

function hexChannels(hex: string) {
  return [0, 2, 4].map(start => parseInt(hex.slice(start, start + 2), 16) / 255);
}

function luminance(channels: number[]) {
  const [r, g, b] = channels.map(value =>
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

test.each([":root", ".dark"])("project text and controls have sufficient contrast in %s", selector => {
  const block = readFileSync("src/index.css", "utf8").split(selector + " {")[1]!.split("}")[0]!;
  const colors = new Map([...block.matchAll(/--([\w-]+): #([a-f0-9]{6});/g)]
    .map(match => [match[1]!, luminance(hexChannels(match[2]!))]));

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
  check("hero-highlight", "hero", 3);
  if (selector === ".dark") check("primary", "hero", 3);
  for (const stage of ["blue", "purple", "teal", "pink", "green"]) {
    check("stage-" + stage + "-text", "stage-" + stage);
  }
  check("amber", "stage-orange");
});

const accentCases = ["indigo", "pink", "blue", "green", "orange"].flatMap(accent =>
  ["light", "dark"].map(theme => ({ accent, theme })));

test.each(accentCases)("$accent on $theme provides contrast for accent text and controls", ({ accent, theme }) => {
  const css = readFileSync("src/index.css", "utf8");
  const dark = theme === "dark";
  function tokens(selector: string) {
    const block = css.split(selector)[1]!.split("}")[0]!;
    return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)]
      .map(([, name, value]) => [name, value]));
  }
  const values = { ...tokens(":root {"), ...(dark ? tokens(".dark {") : {}) };
  if (accent !== "indigo") {
    Object.assign(values, tokens(`.accent-swatch[data-swatch=${accent}] {`),
      tokens(":root[data-accent]:not([data-accent=indigo]) {"),
      tokens(":root[data-accent]:not([data-accent=indigo]) .next-deadline {"));
  }

  // Resolve the sRGB palette formulas so the assertions follow changes to the stylesheet.
  function rgb(value: string): number[] {
    const reference = value.match(/^var\(--([\w-]+)\)$/);
    if (reference) return rgb(values[reference[1]!]!);
    const choice = value.match(/^light-dark\(([^,]+), (.+)\)$/);
    if (choice) return rgb(choice[dark ? 2 : 1]!);
    const mix = value.match(/^color-mix\(in srgb, (.+) (\d+)%, (.+)\)$/);
    if (mix) {
      const weight = Number(mix[2]) / 100;
      const base = rgb(mix[3]!);
      return rgb(mix[1]!).map((channel, i) => weight * channel + (1 - weight) * base[i]!);
    }
    const hex = value === "white" ? "#ffffff" : value === "black" ? "#000000" : value;
    expect(hex).toMatch(/^#[a-f0-9]{6}$/);
    return hexChannels(hex.slice(1));
  }

  function check(text: string, surface: string, minimum = 4.5) {
    const light = (name: string) => luminance(rgb(values[name]!));
    const a = light(text);
    const b = light(surface);
    expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), text + " on " + surface)
      .toBeGreaterThanOrEqual(minimum);
  }

  check("primary-foreground", "primary");
  check("hero-text", "hero");
  check("hero-highlight", "hero", 3);
  check("primary", "track", 3);
  if (dark) check("primary", "hero", 3);
  // Indigo retains its original hero track and focus styling.
  if (accent !== "indigo") {
    check("primary-foreground", "primary-hover");
    check("hero-highlight", "hero-track", 3);
    check("focus-ring", "hero", 3);
  }
  for (const surface of ["background", "card", "sidebar", "accent", "filter-selected", "current-day", "upcoming", "upcoming-selected", "calendar-task"]) {
    check("foreground", surface);
    check("ring", surface, 3);
  }
  for (const surface of ["card", "outside-month", "current-day"]) check("more-events", surface);
  for (const surface of ["card", "sidebar"]) check("requirement-link", surface);
  for (const surface of ["background", "card", "sidebar"]) check("primary", surface);
  for (const surface of ["upcoming", "upcoming-selected"]) check("upcoming-text", surface);
  check("calendar-task-text", "calendar-task");
  check("progress-text", "filter-selected");
  check("muted-foreground", "filter-selected");
  check("weekday", "sidebar");
});
