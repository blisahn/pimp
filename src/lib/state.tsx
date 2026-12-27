import { useI18n } from "@/lib/i18n";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { loadApi, type Api } from "./api";
import type { Action, ApiError, BackupStatus, Change, DateString, Id, Snapshot } from "./model";
import { dismissDeletionUndo, dismissUndoNotifications, notifyAssistantChanges, notifyError, notifySuccess } from "./i18n/notifications";
import { Backups } from "@/components/Backups";
import { Button } from "@/components/ui/button";

export function reportError(error: unknown) {
  const code = (error as ApiError | null)?.code;
  notifyError(t => code && Object.hasOwn(t.errors, code) ? t.errors[code] : t.operationFailed);
}

interface State {
  snapshot: Snapshot;
  loading: boolean;
  writeRevision: number;
  historyRevision: number;
  finishedId?: Id;
  holdRefresh: () => () => void;
  readSnapshot: () => Promise<Snapshot>;
  history: (limit: number, before?: Id | null) => Promise<Change[]>;
  onShowAssistants: (handler: () => void) => () => void;
  backupStatus: () => Promise<BackupStatus>;
  restoreBackup: (day: DateString) => Promise<boolean>;
  undo: (action: Action) => React.MouseEventHandler<HTMLButtonElement>;
  // Undefined means the write failed. Creates return ids, undoable deletes return tokens and other writes return null.
  apply: (action: Action, onError?: (error: ApiError | null) => void) => Promise<Id | null | undefined>;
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
  const dataVersionRef = useRef<number | undefined>(undefined);
  const seenChangeIdRef = useRef<Id | undefined>(undefined);
  const showAssistantsRef = useRef<() => void>(() => {});
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [loading, setLoading] = useState(true);
  const [restoring, setRestoring] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [writeRevision, setWriteRevision] = useState(0);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [finishedId, setFinishedId] = useState<Id>();
  const [writeReadFailed, setWriteReadFailed] = useState(false);
  const ready = snapshot !== undefined;

  const holdRefresh = useCallback(() => {
    refreshHolds.current++;
    return () => { refreshHolds.current--; };
  }, []);

  const readSnapshot = useCallback(async () => {
    if (!api.current) throw new Error("Missing app connection");
    return api.current.snapshot();
  }, []);

  const history = useCallback(async (limit: number, before?: Id | null) => {
    if (!api.current) throw new Error("Missing app connection");
    return api.current.history(limit, before);
  }, []);

  const onShowAssistants = useCallback((handler: () => void) => {
    showAssistantsRef.current = handler;
    return () => { showAssistantsRef.current = () => {}; };
  }, []);

  useEffect(() => {
    let active = true;
    loadApi().then(async client => {
      if (!active) return;
      api.current = client;
      const data = await client.snapshot();
      if (!active) return;
      const [ver, latest] = await Promise.all([
        client.dataVersion().catch(() => undefined),
        client.history(1, null).catch(() => undefined),
      ]);
      if (active) {
        dataVersionRef.current = ver;
        seenChangeIdRef.current = latest ? (latest[0]?.id ?? 0) : undefined;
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
    const checkAssistantChanges = async (isCurrent: () => boolean) => {
      try {
        const seen = seenChangeIdRef.current;
        if (seen === undefined) {
          const latest = await client.history(1, null);
          if (!isCurrent()) return;
          seenChangeIdRef.current = latest[0]?.id ?? 0;
          return;
        }
        const batch: Change[] = [];
        let before: Id | null = null;
        while (true) {
          const page = await client.history(50, before);
          if (!isCurrent()) return;
          let reachedSeen = false;
          for (const entry of page) {
            if (entry.id <= seen) {
              reachedSeen = true;
              break;
            }
            if (!entry.undone) batch.push(entry);
          }
          if (reachedSeen || page.length < 50) break;
          before = page[page.length - 1]!.id;
        }
        if (batch.length > 0) {
          seenChangeIdRef.current = Math.max(seen, ...batch.map(entry => entry.id));
          const agents = [...new Set(batch.map(entry => entry.agent))];
          notifyAssistantChanges(
            agents.length === 1 ? agents[0]! : null,
            batch.length,
            () => showAssistantsRef.current(),
          );
        }
      } catch {
        // Ignore history read errors during background refresh.
      }
    };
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
          setHistoryRevision(n => n + 1);
          await checkAssistantChanges(current);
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
    const poll = async () => {
      const version = generation.current;
      // Held refreshes keep the old version, so the change is picked up afterwards.
      if (document.visibilityState !== "visible" || writing.current || inFlight !== undefined || refreshHolds.current) return;
      try {
        const next = await client.dataVersion();
        if (!active || generation.current !== version || writing.current || inFlight !== undefined) return;
        if (dataVersionRef.current === undefined) {
          dataVersionRef.current = next;
          return;
        }
        if (next !== dataVersionRef.current) {
          dataVersionRef.current = next;
          await refresh();
        }
      } catch {
        // A failed data_version check is silent.
      }
    };
    const timer = window.setInterval(refresh, 60_000);
    const versionTimer = window.setInterval(poll, 2_000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.clearInterval(versionTimer);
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
      dataVersionRef.current = undefined;
      try {
        const data = await client.snapshot();
        const latest = await client.history(1, null).catch(() => undefined);
        seenChangeIdRef.current = latest ? (latest[0]?.id ?? 0) : undefined;
        setSnapshot(data);
        setHistoryRevision(n => n + 1);
        setWriteReadFailed(false);
        notifySuccess(t => t.backupRestored);
      } catch (e) {
        setWriteReadFailed(true);
        setSnapshot(undefined);
        reportError(e);
      }
      return true;
    } catch (e) {
      reportError(e);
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

  async function apply(action: Action, onError?: (error: ApiError | null) => void) {
    const client = api.current;
    if (!client || !ready || writing.current) return;
    writing.current = true;
    // Invalidate background reads before the write starts, even if it fails.
    generation.current++;
    setLoading(true);
    try {
      const id = await client.apply(action);
      if (action.type.startsWith("delete_") || action.type === "undo_change") dismissDeletionUndo();
      // Do not offer to resubmit an already committed write if the read fails.
      try {
        setSnapshot(await client.snapshot());
        setFinishedId(action.type === "set_task_done" && action.done ? action.id : undefined);
        setWriteRevision(n => n + 1);
      } catch (e) {
        setWriteReadFailed(true);
        setSnapshot(undefined);
        reportError(e);
      }
      return id;
    } catch (e) {
      reportError(e);
      onError?.((e as ApiError | null) ?? null);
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
  return <Context.Provider value={{ snapshot, loading: loading || restoring, writeRevision, historyRevision, finishedId,
    holdRefresh, readSnapshot, history, onShowAssistants, apply, undo, backupStatus, restoreBackup }}>{children}</Context.Provider>;
}
