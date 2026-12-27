import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { loadApi, type Api } from "./api";
import type { Action, ApiError, Id, Snapshot } from "./model";
import { Button } from "@/components/ui/button";

const messages: Record<ApiError["code"], string> = {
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
  return message;
}

interface State {
  snapshot: Snapshot;
  loading: boolean;
  error: string | null;
  // Undefined means the write failed. Null is a successful update or deletion.
  apply: (action: Action) => Promise<Id | null | undefined>;
}

const Context = createContext<State | null>(null);
export function useApp() {
  const state = useContext(Context);
  if (!state) throw new Error("Missing app provider");
  return state;
}

export function Provider({ children }: { children: ReactNode }) {
  const api = useRef<Api | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    loadApi().then(async client => {
      const data = await client.snapshot();
      if (active) {
        api.current = client;
        setSnapshot(data);
      }
    }).catch(e => {
      if (active) setError(report(e));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [attempt]);

  async function apply(action: Action) {
    if (!api.current || loading) return;
    setLoading(true);
    setError(null);
    try {
      const id = await api.current.apply(action);
      // Do not offer to resubmit an already committed write if the read fails.
      try {
        setSnapshot(await api.current.snapshot());
      } catch (e) {
        setSnapshot(undefined);
        setError(report(e));
      }
      return id;
    } catch (e) {
      setError(report(e));
    } finally {
      setLoading(false);
    }
  }

  if (!snapshot) return <div className="centered" role="status">
    {loading ? "Yükleniyor…" : <>{error}
      <Button onClick={() => { setLoading(true); setAttempt(n => n + 1); }}>Tekrar dene</Button>
    </>}
  </div>;
  return <Context.Provider value={{ snapshot, loading, error, apply }}>{children}</Context.Provider>;
}
