import { toast } from "sonner";
import { currentMessages } from "./messages";
import type { Messages } from "./tr";

type ToastId = ReturnType<typeof toast>;
type ShowToast = (t: Messages, id?: ToastId) => ToastId;

const notifications = new Map<ToastId, ShowToast>();

function activeNotifications() {
  const ids = new Set(toast.getToasts().map(item => item.id));
  for (const id of notifications.keys()) {
    if (!ids.has(id)) notifications.delete(id);
  }
  return notifications;
}

function show(showToast: ShowToast) {
  activeNotifications();
  const id = showToast(currentMessages());
  notifications.set(id, showToast);
  return id;
}

export function notifyError(message: (t: Messages) => string) {
  return show((t, id) => id === undefined ? toast.error(message(t)) : toast.error(message(t), { id }));
}

export function notifyWithUndo(message: (t: Messages) => string, onClick: () => void) {
  return show((t, id) => toast.success(message(t), {
    id,
    duration: 8000,
    action: { label: t.undo, onClick },
  }));
}

export function translateNotifications() {
  const t = currentMessages();
  for (const [id, showToast] of activeNotifications()) showToast(t, id);
}
