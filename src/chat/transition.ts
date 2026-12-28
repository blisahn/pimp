import { flushSync } from "react-dom";

// Capture only the surface that is changing. The live thread and its controls
// keep their identity, and switching never mounts a second copy of a long log.
let current: ViewTransition | undefined;
export function chatTransition(surface: "page" | "log", change: () => void) {
  if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    change();
    return;
  }
  document.documentElement.dataset.chatTransition = surface;
  const transition = document.startViewTransition(() => flushSync(change));
  current = transition;
  // A newer transition skips this one, which is fine.
  transition.ready.catch(() => {});
  void transition.finished.finally(() => {
    if (current === transition) {
      current = undefined;
      delete document.documentElement.dataset.chatTransition;
    }
  });
}
