import { expect, test, vi } from "vitest";

const { render } = vi.hoisted(() => ({ render: vi.fn() }));
vi.mock("react-dom/client", () => ({ createRoot: () => ({ render }) }));
vi.mock("./App", () => ({ default: () => null }));

test("the entry point applies the stored accent before the first render", async () => {
  localStorage.setItem("pimp.settings", '{"accent":"green"}');
  render.mockImplementation(() => {
    expect(document.documentElement.dataset.accent).toBe("green");
  });
  await import("./main");
  expect(render).toHaveBeenCalledOnce();
});
