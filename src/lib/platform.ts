export function isMac() {
  return navigator.platform.startsWith("Mac");
}

export function shortcut(key: "b" | "j" | "k") {
  const mac = isMac();
  return {
    label: (mac ? "⌘" : "Ctrl ") + key.toUpperCase(),
    aria: (mac ? "Meta+" : "Control+") + key,
  };
}
