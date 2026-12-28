import { expect, test, vi } from "vitest";

const { render } = vi.hoisted(() => ({ render: vi.fn() }));
vi.mock("react-dom/client", () => ({ createRoot: () => ({ render }) }));
vi.mock("./App", () => ({ default: () => null }));

test("the entry point applies the stored theme and accent before the first render", async () => {
  localStorage.setItem("pimp.settings", '{"theme":"black","accent":"green"}');
  render.mockImplementation(() => {
    expect([...document.documentElement.classList]).toEqual(expect.arrayContaining(["dark", "black"]));
    expect(document.documentElement.dataset.accent).toBe("green");
  });
  await import("./main");
  expect(render).toHaveBeenCalledOnce();
});
