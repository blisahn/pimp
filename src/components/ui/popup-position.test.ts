import { waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { snapPopupPosition } from "./popup-position";

test("popup positioning snaps to CSS pixels when Radix updates its coordinates", async () => {
  const wrapper = document.createElement("div");
  wrapper.setAttribute("data-radix-popper-content-wrapper", "");
  const content = wrapper.appendChild(document.createElement("div"));
  wrapper.style.transform = "translate(0, -200%)";
  const disconnect = snapPopupPosition(content);
  try {
    expect(wrapper.hasAttribute("data-snapped-popup")).toBe(false);
    wrapper.style.transform = "translate(71.25px, 205.75px)";
    await waitFor(() => expect(wrapper.hasAttribute("data-snapped-popup")).toBe(true));
    expect(wrapper.style.getPropertyValue("--popup-left")).toBe("71px");
    expect(wrapper.style.getPropertyValue("--popup-top")).toBe("206px");
    wrapper.style.transform = "translate(71.25px, 94.5px)";
    await waitFor(() => expect(wrapper.style.getPropertyValue("--popup-top")).toBe("95px"));
  } finally {
    disconnect?.();
  }
});
