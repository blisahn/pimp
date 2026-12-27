// Keep Radix's collision handling while laying out popup text at whole CSS pixels.
export function snapPopupPosition(content: HTMLElement | null) {
  const wrapper = content?.parentElement;
  if (!wrapper?.hasAttribute("data-radix-popper-content-wrapper")) return;

  const update = () => {
    const match = /^translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)$/.exec(wrapper.style.transform);
    if (!match) {
      wrapper.removeAttribute("data-snapped-popup");
      return;
    }
    const left = Math.round(Number(match[1])) + "px";
    const top = Math.round(Number(match[2])) + "px";
    if (wrapper.style.getPropertyValue("--popup-left") !== left) wrapper.style.setProperty("--popup-left", left);
    if (wrapper.style.getPropertyValue("--popup-top") !== top) wrapper.style.setProperty("--popup-top", top);
    wrapper.setAttribute("data-snapped-popup", "");
  };

  const observer = new MutationObserver(update);
  observer.observe(wrapper, { attributes: true, attributeFilter: ["style"] });
  update();
  return () => observer.disconnect();
}
