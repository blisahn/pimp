import { useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import { useApp, reportError } from "@/lib/state";
import { useI18n } from "@/lib/i18n";
import type { ChatEntry, InstalledBackend } from "@/lib/chat";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { names, useWords } from "./words";

export function Earlier({ current, select, reset }: {
  current?: string; select: (id: string) => void; reset: () => void;
}) {
  const { client } = useApp();
  const { t } = useI18n();
  const w = useWords();
  const [items, setItems] = useState<ChatEntry[]>();
  const [remaining, setRemaining] = useState<InstalledBackend[]>([]);
  const [confirm, setConfirm] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    client.chatList().then(setItems, error => { reportError(error); setItems([]); });
  }, [client]);

  async function remove(id: string) {
    setBusy(true);
    try {
      const result = await client.chatDelete(id);
      setRemaining(result.remaining_programs);
      setItems(items => items?.filter(item => item.id !== id));
      if (id === current) reset();
    } catch (error) { reportError(error); }
    finally { setConfirm(undefined); setBusy(false); }
  }

  return <div className="min-h-0 flex-1 overflow-auto px-4 py-2">
    {!items ? t.loading : !items.length && w("Önceki sohbet yok.", "No previous chats.")}
    {!!remaining.length && <p role="alert">{w("Kopya silinemedi", "Could not delete copy")} · {remaining.map(b => names[b]).join(", ")}</p>}
    {items?.map((item, i) => {
      const { id } = item;
      const title = item.type === "summary" ? item.title : w("Hasarlı sohbet", "Damaged chat");
      return <div className="flex items-center gap-2 border-b py-2" key={id ?? i}>
        <button className="min-w-0 flex-1 text-left" disabled={item.type === "damaged"}
          onClick={() => id && select(id)}>{title}
          {item.type === "summary" && <small className="block">{new Date(item.updated).toLocaleDateString(document.documentElement.lang)}</small>}
        </button>
        {item.type === "summary" && id && <AlertDialog open={confirm === id} onOpenChange={value => !busy && setConfirm(value ? id : undefined)}>
          <AlertDialogTrigger asChild><Button variant="ghost" size="icon" aria-label={t.delete + " " + title}><Trash2/></Button></AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{w("Sohbet silinsin mi?", "Delete chat?")}</AlertDialogTitle>
              <AlertDialogDescription>{w("Bu işlem geri alınamaz.", "This cannot be undone.")}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy}>{t.cancel}</AlertDialogCancel>
              <Button variant="destructive" disabled={busy} onClick={() => remove(id)}>{t.delete}</Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>}
      </div>;
    })}
  </div>;
}
