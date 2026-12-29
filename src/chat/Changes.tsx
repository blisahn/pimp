import { useEffect, useState } from "react";
import { useI18n } from "@/lib/i18n";
import type { Change, Id } from "@/lib/model";
import { useApp } from "@/lib/state";
import { Button } from "@/components/ui/button";
import { ChangeRow } from "@/screens/assistants/Assistants";
import { useChatUndo } from "./options";
import { useWords } from "./words";

export function Changes({ ids, open }: { ids: Id[]; open: (id: Id) => void }) {
  const { client, historyRevision, writeRevision, apply, loading } = useApp();
  const { blocked, run } = useChatUndo();
  const [entries, setEntries] = useState<Change[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [reload, refresh] = useState(0);
  const { t } = useI18n();
  const w = useWords();
  useEffect(() => {
    let active = true;
    client.changes(ids).then(data => {
      if (!active) return;
      setEntries(data.sort((a, b) => b.id - a.id));
      setFailed(false);
    }, () => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [ids, historyRevision, writeRevision, client, reload]);

  const undo = (changes: Change[]) => run(async signal => {
    setBusy(true);
    setStopped(false);
    try {
      for (const change of changes) {
        // An earlier change can become reversible after undoing a later one.
        const result = await apply({ type: "undo_change", id: change.id }, {
          undoingCreation: change.created,
          onError: error => {
            if (error?.code === "changed_since") setStopped(true);
          },
        });
        if (signal.aborted || result === undefined) break;
      }
    } finally {
      if (!signal.aborted) {
        refresh(n => n + 1);
        setBusy(false);
      }
    }
  });
  const current = entries.filter(e => ids.includes(e.id));
  const remaining = current.filter(e => !e.undone);
  if (failed) return <p role="alert">{t.historyLoadFailed} <Button onClick={() => refresh(n => n + 1)}>{t.retry}</Button></p>;
  const compact = current.length > 2;
  const signature = (change: Change) => JSON.stringify([change.agent, change.item, change.created, change.title]);
  const counts = new Map<string, number>();
  if (compact) for (const change of current) {
    const key = signature(change);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const all = remaining.length > 1 && <Button variant="outline" size="sm" disabled={busy || loading || blocked} className="disabled:pointer-events-auto"
    title={blocked && !busy ? w("Sohbet işleminin bitmesini bekle", "Wait for the chat operation to finish") : undefined}
    onClick={() => undo(remaining)}>{w("Tümünü geri al", "Undo all")}</Button>;
  return <div className="chat-changes">
    {compact && <div className="flex items-center justify-between gap-2 border-b pb-2 text-sm">
      <strong>{current.length} {w("değişiklik", "changes")}</strong>{all}
    </div>}
    <ul>{current.map(change => <ChangeRow key={change.id} change={change} open={open} compact={compact}
      ambiguous={compact && counts.get(signature(change))! > 1} undoing={busy} onUndo={item => undo([item])}/>)}</ul>
    {!compact && all}
    {stopped && <p role="alert">{w("Kayıt sonradan değişti. Geri alma durdu.", "A record changed since. Undo stopped.")}</p>}
  </div>;
}
