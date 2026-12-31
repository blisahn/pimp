import { useI18n } from "@/lib/i18n";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { loadApi, type Api } from "./api";
import type { Action, ApiError, BackupStatus, Change, DateString, Id, Snapshot } from "./model";
import { dismissDeletionUndo, dismissUndoNotifications, notifyAssistantChanges, notifyError, notifySuccess } from "./i18n/notifications";
import { Backups } from "@/components/Backups";
import { Button } from "@/components/ui/button";

export function reportError(error: unknown) {
  const code = (error as ApiError | null)?.code;
  notifyError(t => code && Object.hasOwn(t.errors, code) ? t.errors[code as keyof typeof t.errors] : t.operationFailed);
}

interface State {
  client: Api;
  chatWrites: React.RefObject<{ pending: boolean; ids: Set<Id> }>;
  snapshot: Snapshot;
  loading: boolean;
  restoring: boolean;
  writeRevision: number;
  historyRevision: number;
  restoreRevision: number;
  finishedId?: Id;
  holdRefresh: () => () => void;
  applyLatest: (build: (snapshot: Snapshot) => Action | null) => Promise<Id | null | undefined>;
  history: (limit: number, before?: Id | null) => Promise<Change[]>;
  onShowAssistants: (handler: () => void) => () => void;
  backupStatus: () => Promise<BackupStatus>;
  restoreBackup: (day: DateString) => Promise<boolean>;
  undo: (action: Action) => React.MouseEventHandler<HTMLButtonElement>;
  // Undefined means the write failed. Creates return ids, undoable deletes return tokens and other writes return null.
  apply: (action: Action, options?: ApplyOptions) => Promise<Id | null | undefined>;
}

interface ApplyOptions {
  expected?: number;
  onError?: (error: ApiError | null) => boolean | void;
  undoingCreation?: boolean;
}

async function latestChangeId(client: Api) {
  const latest = await client.history(1, null).catch(() => undefined);
  return latest ? (latest[0]?.id ?? 0) : undefined;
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
  const chatWrites = useRef({ pending: false, ids: new Set<Id>() });
  const writing = useRef(false);
  const generation = useRef(0);
  const database = useRef(0);
  const refreshHolds = useRef(0);
  const dataVersionRef = useRef<number | undefined>(undefined);
  const seenChangeIdRef = useRef<Id | undefined>(undefined);
  const showAssistantsRef = useRef<() => void>(() => {});
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [loading, setLoading] = useState(true);
  const [restoring, setRestoring] = useState(false);
  const [restoreRevision, setRestoreRevision] = useState(0);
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
      const latest = await latestChangeId(client);
      if (!active) return;
      const data = await client.snapshot();
      if (active) {
        dataVersionRef.current = data.data_version;
        seenChangeIdRef.current = latest;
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
    let checkInitialHistory = true;
    const checkAssistantChanges = async (isCurrent: () => boolean): Promise<boolean> => {
      try {
        // Wait for exact turn IDs before announcing concurrent external writes.
        if (chatWrites.current.pending) return false;
        const seen = seenChangeIdRef.current;
        if (seen === undefined) {
          const latest = await latestChangeId(client);
          if (!isCurrent() || latest === undefined) return false;
          seenChangeIdRef.current = latest;
          return true;
        }
        const batch: Change[] = [];
        let newest: Id | undefined;
        let before: Id | null = null;
        while (true) {
          const page = await client.history(50, before);
          if (!isCurrent()) return false;
          let reachedSeen = false;
          for (const entry of page) {
            if (entry.id <= seen) {
              reachedSeen = true;
              break;
            }
            newest ??= entry.id;
            if (!entry.undone && !chatWrites.current.ids.has(entry.id)) batch.push(entry);
          }
          if (reachedSeen || page.length < 50) break;
          before = page[page.length - 1]!.id;
        }
        if (chatWrites.current.pending) return false;
        seenChangeIdRef.current = newest ?? seen;
        for (const id of chatWrites.current.ids) {
          if (id <= seenChangeIdRef.current) chatWrites.current.ids.delete(id);
        }
        if (batch.length > 0) {
          const agents = [...new Set(batch.map(entry => entry.agent))];
          notifyAssistantChanges(
            agents.length === 1 ? agents[0]! : null,
            batch.length,
            () => showAssistantsRef.current(),
          );
        }
        return true;
      } catch {
        return false;
      }
    };
    const canRefresh = () => document.visibilityState === "visible" && !writing.current && !refreshHolds.current;
    const refresh = async () => {
      const version = generation.current;
      if (!canRefresh() || inFlight === version) return;
      inFlight = version;
      const current = () => active && generation.current === version && canRefresh();
      try {
        const data = await client.snapshot();
        if (!current()) return;
        reported = false;
        setFinishedId(undefined);
        setSnapshot(data);
        setHistoryRevision(n => n + 1);
        if (await checkAssistantChanges(current) && current()) {
          dataVersionRef.current = data.data_version;
          checkInitialHistory = false;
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
      if (!canRefresh() || inFlight === version) return;
      try {
        const next = await client.dataVersion();
        const current = () => active && generation.current === version && canRefresh();
        if (!current() || inFlight === version) return;
        if (next !== dataVersionRef.current) {
          await refresh();
        } else if (checkInitialHistory) {
          inFlight = version;
          try {
            if (await checkAssistantChanges(current) && current()) checkInitialHistory = false;
          } finally {
            if (inFlight === version) inFlight = undefined;
          }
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
  }, [ready, restoreRevision]);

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
      chatWrites.current.ids.clear();
      database.current++;
      setRestoreRevision(database.current);
      dismissUndoNotifications();
      setFinishedId(undefined);
      try {
        seenChangeIdRef.current = await latestChangeId(client);
        const data = await client.snapshot();
        dataVersionRef.current = data.data_version;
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

  async function apply(action: Action, { expected, onError, undoingCreation }: ApplyOptions = {}) {
    const client = api.current;
    if (!client || !ready || writing.current) return;
    writing.current = true;
    // Invalidate background reads before the write starts, even if it fails.
    generation.current++;
    setLoading(true);
    try {
      const id = await (expected === undefined ? client.apply(action) : client.apply(action, expected));
      if (action.type.startsWith("delete_") || undoingCreation) dismissDeletionUndo();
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
      if (!onError?.((e as ApiError | null) ?? null)) reportError(e);
    } finally {
      writing.current = false;
      setLoading(false);
    }
  }

  async function applyLatest(build: (fresh: Snapshot) => Action | null) {
    const client = api.current;
    if (!client || !ready || writing.current) return;
    const revision = database.current;
    try {
      for (let retries = 0; ; retries++) {
        const readGeneration = generation.current;
        const fresh = await client.snapshot();
        if (database.current !== revision) return;
        if (generation.current !== readGeneration) {
          if (!writing.current && retries < 3) continue;
          reportError({ code: "stale" });
          return;
        }
        const action = build(fresh);
        if (!action) return;
        let retry = false;
        const id = await apply(action, {
          expected: fresh.data_version,
          onError: error => (retry = error?.code === "stale" && retries < 3),
        });
        if (!retry) return id;
      }
    } catch (error) {
      reportError(error);
    }
  }

  if (!snapshot) return <div className="centered load-screen px-4 py-6">
    {loading ? <p role="status">{t.loading}</p> : <>
      <p role="alert">{writeReadFailed ? t.savedButReadFailed : t.loadFailed}</p>
      <Button disabled={restoring} onClick={() => { setLoading(true); setAttempt(n => n + 1); }}>{t.retry}</Button>
      {api.current && <Backups loadStatus={backupStatus} restore={restoreBackup} busy={restoring}/>}
    </>}
  </div>;
  return <Context.Provider value={{ client: api.current!, chatWrites, snapshot, loading: loading || restoring, restoring, writeRevision, historyRevision,
    restoreRevision, finishedId, holdRefresh, applyLatest, history, onShowAssistants,
    apply, undo, backupStatus, restoreBackup }}>{children}</Context.Provider>;
}
