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
