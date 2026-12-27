import { useI18n } from "@/lib/i18n";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { loadApi, type Api } from "./api";
import type { Action, ApiError, BackupStatus, DateString, Id, Snapshot } from "./model";
import { dismissDeletionUndo, dismissUndoNotifications, notifyError, notifySuccess } from "./i18n/notifications";
import { Backups } from "@/components/Backups";
import { Button } from "@/components/ui/button";

function report(error: unknown) {
  const code = (error as ApiError | null)?.code;
  notifyError(t => code && Object.hasOwn(t.errors, code) ? t.errors[code] : t.operationFailed);
}

interface State {
  snapshot: Snapshot;
  loading: boolean;
  writeRevision: number;
  finishedId?: Id;
  holdRefresh: () => () => void;
  backupStatus: () => Promise<BackupStatus>;
  restoreBackup: (day: DateString) => Promise<boolean>;
  undo: (action: Action) => React.MouseEventHandler<HTMLButtonElement>;
  // Undefined means the write failed. Creates return ids, undoable deletes return tokens and other writes return null.
  apply: (action: Action) => Promise<Id | null | undefined>;
}

const Context = createContext<State | null>(null);
export function useApp() {
  const state = useContext(Context);
  if (!state) throw new Error("Missing app provider");
  return state;
}

export function useRefreshHold(active: boolean) {
  const { holdRefresh } = useApp();
  useLayoutEffect(() => {
    // Keep the rendered snapshot stable while a drag or anchored popup is active.
    if (active) return holdRefresh();
  }, [active, holdRefresh]);
}

export function Provider({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const api = useRef<Api | null>(null);
  const writing = useRef(false);
  const generation = useRef(0);
  const refreshHolds = useRef(0);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [loading, setLoading] = useState(true);
  const [restoring, setRestoring] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [writeRevision, setWriteRevision] = useState(0);
  const [finishedId, setFinishedId] = useState<Id>();
  const [writeReadFailed, setWriteReadFailed] = useState(false);
  const ready = snapshot !== undefined;

  const holdRefresh = useCallback(() => {
    refreshHolds.current++;
    return () => { refreshHolds.current--; };
  }, []);

  useEffect(() => {
    let active = true;
    loadApi().then(async client => {
      if (!active) return;
      api.current = client;
      const data = await client.snapshot();
      if (active) {
        setSnapshot(data);
        setWriteReadFailed(false);
      }
    }).catch(() => {
      if (active) setSnapshot(undefined);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [attempt]);

  useEffect(() => {
    const client = api.current;
    if (!ready || !client) return;
    let active = true;
    let inFlight: number | undefined;
    let reported = false;
    const refresh = async () => {
      const version = generation.current;
      if (document.visibilityState !== "visible" || writing.current || inFlight === version) return;
      inFlight = version;
      const current = () => active && generation.current === version;
      try {
        const data = await client.snapshot();
        if (!current()) return;
        reported = false;
        if (!refreshHolds.current) {
          setFinishedId(undefined);
          setSnapshot(data);
        }
      } catch {
        if (current() && !reported) {
          reported = true;
          notifyError(t => t.refreshFailed);
        }
      } finally {
        if (inFlight === version) inFlight = undefined;
      }
    };
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [ready]);

  const backupStatus = useCallback(async () => {
    if (!api.current) throw new Error("Missing app connection");
    return api.current.backupStatus();
  }, []);

  async function restoreBackup(day: DateString) {
    const client = api.current;
    if (!client || writing.current) return false;
    writing.current = true;
    generation.current++;
    setRestoring(true);
    try {
      await client.restoreBackup(day);
      dismissUndoNotifications();
      setFinishedId(undefined);
      try {
        setSnapshot(await client.snapshot());
        setWriteReadFailed(false);
        notifySuccess(t => t.backupRestored);
      } catch (e) {
        setWriteReadFailed(true);
        setSnapshot(undefined);
        report(e);
      }
      return true;
    } catch (e) {
      report(e);
      return false;
    } finally {
      writing.current = false;
      setRestoring(false);
    }
  }

  const undo = (action: Action): React.MouseEventHandler<HTMLButtonElement> => event => {
    // Sonner leaves the action available when the click is cancelled.
    if (writing.current) event.preventDefault();
    else void apply(action);
  };

  async function apply(action: Action) {
    const client = api.current;
    if (!client || !ready || writing.current) return;
    writing.current = true;
    // Invalidate background reads before the write starts, even if it fails.
    generation.current++;
    setLoading(true);
    try {
      const id = await client.apply(action);
      if (action.type.startsWith("delete_")) dismissDeletionUndo();
      // Do not offer to resubmit an already committed write if the read fails.
      try {
        setSnapshot(await client.snapshot());
        setFinishedId(action.type === "set_task_done" && action.done ? action.id : undefined);
        setWriteRevision(n => n + 1);
      } catch (e) {
        setWriteReadFailed(true);
        setSnapshot(undefined);
        report(e);
      }
      return id;
    } catch (e) {
      report(e);
    } finally {
      writing.current = false;
      setLoading(false);
    }
  }

  if (!snapshot) return <div className="centered load-screen px-4 py-6">
    {loading ? <p role="status">{t.loading}</p> : <>
      <p role="alert">{writeReadFailed ? t.savedButReadFailed : t.loadFailed}</p>
      <Button disabled={restoring} onClick={() => { setLoading(true); setAttempt(n => n + 1); }}>{t.retry}</Button>
      {api.current && <Backups loadStatus={backupStatus} restore={restoreBackup} busy={restoring}/>}
    </>}
  </div>;
  return <Context.Provider value={{ snapshot, loading: loading || restoring, writeRevision, finishedId,
    holdRefresh, apply, undo, backupStatus, restoreBackup }}>{children}</Context.Provider>;
}
