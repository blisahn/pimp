import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { loadApi, type Api } from "./api";
import type { Action, ApiError, Id, Snapshot } from "./model";
import { Button } from "@/components/ui/button";

const messages: Record<ApiError["code"], string> = {
  duplicate_name: "Bu adla bir alan zaten var.",
  not_found: "Kayıt bulunamadı.",
  invalid: "Bilgileri kontrol edip tekrar dene.",
  stage_not_empty: "Önce bu aşamadaki projeleri taşı.",
  last_stage: "Son aşama silinemez.",
  storage: "Veritabanına erişilemedi.",
};

function report(error: unknown) {
  const code = (error as ApiError | null)?.code;
  const message = (code && messages[code]) || "İşlem gerçekleştirilemedi.";
  toast.error(message);
}

interface State {
  snapshot: Snapshot;
  loading: boolean;
  writeRevision: number;
  finishedId?: Id;
  holdRefresh: () => () => void;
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
  const api = useRef<Api | null>(null);
  const writing = useRef(false);
  const generation = useRef(0);
  const refreshHolds = useRef(0);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [loading, setLoading] = useState(true);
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
      const data = await client.snapshot();
      if (active) {
        api.current = client;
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
          toast.error("Güncel veriler alınamadı.");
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

  async function apply(action: Action) {
    const client = api.current;
    if (!client || !ready || writing.current) return;
    writing.current = true;
    // Invalidate background reads before the write starts, even if it fails.
    generation.current++;
    setLoading(true);
    try {
      const id = await client.apply(action);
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

  if (!snapshot) return <div className="centered load-screen">
    {loading ? <p role="status">Yükleniyor…</p> : <>
      <p role="alert">{writeReadFailed ? "İşlem kaydedildi ancak güncel veriler açılamadı." : "Veriler açılamadı. Hiçbir veri silinmedi."}</p>
      <Button onClick={() => { setLoading(true); setAttempt(n => n + 1); }}>Tekrar dene</Button>
    </>}
  </div>;
  return <Context.Provider value={{ snapshot, loading, writeRevision, finishedId, holdRefresh, apply }}>{children}</Context.Provider>;
}
