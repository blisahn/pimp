import { toast } from "sonner";
import { currentMessages } from "./messages";
import type { Messages } from "./tr";

type ToastId = ReturnType<typeof toast>;
type ShowToast = (t: Messages, id?: ToastId) => ToastId;

const notifications = new Map<ToastId, ShowToast>();
const undoNotifications = new Set<ToastId>();
let deletionToast: ToastId | undefined;

function activeNotifications() {
  const ids = new Set(toast.getToasts().map(item => item.id));
  for (const id of notifications.keys()) {
    if (!ids.has(id)) {
      notifications.delete(id);
      undoNotifications.delete(id);
    }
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

export function notifySuccess(message: (t: Messages) => string) {
  return show((t, id) => toast.success(message(t), { id }));
}

export function notifyWithUndo(message: (t: Messages) => string, onClick: React.MouseEventHandler<HTMLButtonElement>, toasterId?: string) {
  const undoId = show((t, id) => toast.success(message(t), {
    id,
    toasterId,
    duration: 8000,
    action: { label: t.undo, onClick: event => { if (undoNotifications.has(undoId)) onClick(event); } },
  }));
  undoNotifications.add(undoId);
  return undoId;
}

export function notifyDeletion(name: string, undo: React.MouseEventHandler<HTMLButtonElement>, toasterId?: string) {
  deletionToast = notifyWithUndo(t => t.deleted(name), undo, toasterId);
}

export function notifyAssistantChanges(agent: string | null, count: number, onShow: () => void) {
  return show((t, id) => toast.info(t.assistantChangesToast(agent, count), {
    id,
    duration: 8000,
    action: { label: t.show, onClick: () => onShow() },
  }));
}

export function dismissDeletionUndo() {
  if (deletionToast !== undefined && undoNotifications.delete(deletionToast)) {
    notifications.delete(deletionToast);
    toast.dismiss(deletionToast);
  }
  deletionToast = undefined;
}

export function dismissUndoNotifications() {
  for (const id of undoNotifications) {
    notifications.delete(id);
    toast.dismiss(id);
  }
  undoNotifications.clear();
}

export function translateNotifications() {
  const t = currentMessages();
  for (const [id, showToast] of activeNotifications()) showToast(t, id);
}
