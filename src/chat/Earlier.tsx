import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Ref } from "react";
import { ChevronRight, Ellipsis, PanelLeftClose, Plus } from "lucide-react";
import { useApp, reportError } from "@/lib/state";
import { useI18n } from "@/lib/i18n";
import { useSettings } from "@/lib/settings";
import type { ChatEntry, InstalledBackend } from "@/lib/chat";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { names, useWords } from "./words";

type Summary = Extract<ChatEntry, { type: "summary" }>;

// One scan per window, including across panel unmounts.
let scan = Promise.resolve();

function relative(format: Intl.RelativeTimeFormat, elapsed: number) {
  const minutes = Math.floor(Math.max(0, elapsed) / 60000);
  if (!minutes) return format.format(0, "second");
  if (minutes < 60) return format.format(-minutes, "minute");
  if (minutes < 1440) return format.format(-Math.floor(minutes / 60), "hour");
  return format.format(-Math.floor(minutes / 1440), "day");
}

export const Earlier = memo(function Earlier({ page, current, select, deleted, running, activeId, unread, disabled, hideButton, onHide }: {
  page: boolean; deleted: (id: string) => void; current?: string; select: (id?: string) => void; running: boolean; activeId?: string;
  unread: Set<string>; disabled: boolean; hideButton?: Ref<HTMLButtonElement>; onHide?: () => void;
}) {
  const { client } = useApp();
  const { t } = useI18n();
  const { settings: { language } } = useSettings();
  const w = useWords();
  const [items, setItems] = useState<ChatEntry[]>();
  const [remaining, setRemaining] = useState<InstalledBackend[]>([]);
  const [remainingFiles, setRemainingFiles] = useState(false);
  const [menu, setMenu] = useState<string>();
  const [confirm, setConfirm] = useState<Summary>();
  const [rename, setRename] = useState<Summary>();
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [failed, setFailed] = useState(false);
  const [reload, refresh] = useState(0);
  const [folded, setFolded] = useState(new Set<string | null>());
  const [now, setNow] = useState(Date.now);
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const positions = useRef<Map<string, { top: number; title: string }> | null>(null);
  // Measure only on list changes. Keep animation work out of token and draft updates.
  useLayoutEffect(() => {
    const container = list.current;
    if (!items || !container || !container.animate || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const next = new Map<string, { top: number; title: string }>();
    const start = container.scrollTop;
    const end = start + container.clientHeight;
    for (const row of container.querySelectorAll<HTMLElement>(".chat-row")) {
      const { chatId: id, title } = row.dataset;
      const top = row.offsetTop;
      next.set(id!, { top, title: title! });
      if (top > end || top + row.offsetHeight < start || !positions.current) continue;
      const old = positions.current.get(id!);
      if (old?.top === top && old.title === title) continue;
      const y = old ? Math.max(-64, Math.min(64, old.top - top)) : -6;
      row.animate([{ opacity: old?.title === title ? 1 : 0, transform: "translateY(" + y + "px)" },
        { opacity: 1, transform: "none" }], { duration: 160, easing: "ease-out" });
    }
    positions.current = next;
  }, [items, folded]);
  const format = useMemo(() => new Intl.RelativeTimeFormat(language, { numeric: "auto", style: "short" }), [language]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    function load() {
      scan = scan.then(async () => {
        if (signal.aborted) return;
        setFailed(false);
        try {
          const data = await client.chatList(query, signal);
          if (!signal.aborted) { setItems(data); setNow(Date.now()); }
        } catch { if (!signal.aborted) setFailed(true); }
      });
    }
    if (!query) load();
    const timer = query ? setTimeout(load, 160) : undefined;
    return () => { controller.abort(); clearTimeout(timer); };
  }, [client, query, running, activeId, reload]);

  const groups = useMemo(() => {
    const grouped = new Map<string | null, Summary[]>();
    for (const item of items ?? []) {
      if (item.type === "damaged") continue;
      const group = grouped.get(item.project) ?? [];
      group.push(item);
      grouped.set(item.project, group);
    }
    return [...grouped];
  }, [items]);

  const afterDelete = useRef<HTMLElement | null>(null);
  function restoreFocus(event: Event, id: string) {
    event.preventDefault();
    const row = Array.from(list.current?.querySelectorAll<HTMLElement>(".chat-row") ?? [])
      .find(el => el.dataset.chatId === id);
    const target = afterDelete.current ?? row?.querySelector<HTMLElement>(".chat-item");
    afterDelete.current = null;
    (target?.isConnected ? target : search.current)?.focus();
  }

  async function save(item: Summary, title?: string) {
    setBusy(true);
    try {
      if (title !== undefined) await client.chatRename(item.id, title);
      else {
        const result = await client.chatDelete(item.id);
        setRemaining(result.remaining_programs);
        setRemainingFiles(result.remaining_files);
        deleted(item.id);
        setConfirm(undefined);
        const rows = Array.from(list.current?.querySelectorAll<HTMLElement>(".chat-row") ?? []);
        const index = rows.findIndex(el => el.dataset.chatId === item.id);
        const row = rows[index];
        afterDelete.current = (rows[index + 1] ?? rows[index - 1])?.querySelector<HTMLElement>(".chat-item") ?? search.current;
        if (row?.animate && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
          await row.animate({ opacity: [1, 0], transform: ["none", "translateX(-8px)"] },
            { duration: 120, easing: "ease-in", fill: "forwards" }).finished.catch(() => {});
        }
        setItems(items => items?.filter(entry => entry.id !== item.id));
      }
      refresh(n => n + 1);
      setConfirm(undefined);
      setRename(undefined);
    } catch (error) { reportError(error); }
    finally { setBusy(false); }
  }

  function move(e: React.KeyboardEvent, item?: Summary) {
    if (e.nativeEvent.isComposing || !list.current) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const rows = Array.from(list.current.querySelectorAll<HTMLButtonElement>(".chat-item:enabled"));
      const index = rows.indexOf(e.currentTarget as HTMLButtonElement);
      e.preventDefault();
      rows[index < 0 ? 0 : Math.max(0, index + (e.key === "ArrowDown" ? 1 : -1))]?.focus();
    } else if (item && !disabled && !running && !busy) {
      if (e.key === "F2") { e.preventDefault(); setRename(item); }
      if (e.key === "Delete") { e.preventDefault(); setConfirm(item); }
    }
  }

  const newChat = w("Yeni sohbet", "New chat");
  const label = w("Sohbetlerde ara", "Search chats");
  const hideLabel = w("Sohbet listesini gizle", "Hide chat list");
  return <section className="chat-list flex min-h-0 flex-col gap-2 p-3" aria-label={w("Önceki sohbetler", "Earlier chats")}>
    {page && <>
      <h1 className="sr-only">{t.pages.chat}</h1>
      <div className="flex items-center gap-1">
        <Button size="lg" variant="ghost" className="flex-1 justify-start" disabled={disabled || busy} onClick={() => select()}><Plus/>{newChat}</Button>
        <Button ref={hideButton} size="icon" variant="ghost" title={hideLabel}
          aria-label={hideLabel} aria-expanded={true} onClick={onHide}><PanelLeftClose/></Button>
      </div>
    </>}
    <Input ref={search} placeholder={label} aria-label={label} value={query} onKeyDown={e => move(e)}
      onChange={e => setQuery(e.target.value)}/>
    {!!remaining.length && <p role="alert">{w("Kopya silinemedi", "Could not delete copy")} · {remaining.map(b => names[b]).join(", ")}</p>}
    {remainingFiles && <p role="alert">{t.chatFiles.remainingFiles}</p>}
    <div ref={list} className="relative min-h-0 overflow-auto text-sm">
      {failed ? <Button variant="outline" onClick={() => refresh(n => n + 1)}>{t.operationFailed} · {t.retry}</Button>
        : !items ? <p role="status" className="chat-list-loading">{t.loading}</p> : !items.length && (query ? t.noResults : w("Önceki sohbet yok.", "No previous chats."))}
      {!failed && groups.map(([project, rows]) => {
        const expanded = !folded.has(project);
        return <section key={JSON.stringify(project)}>
          <button className="mt-2 flex w-full items-center gap-1 py-2 text-left font-medium text-muted-foreground"
            aria-expanded={expanded} onClick={() => {
              const next = new Set(folded);
              if (expanded) next.add(project); else next.delete(project);
              setFolded(next);
            }}>
            <ChevronRight size={14} className={expanded ? "rotate-90" : ""}/>
            <span className="truncate">{project ?? w("Genel", "General")}</span>
          </button>
          {expanded && rows.map(item => {
            const { id, updated } = item;
            const title = item.title || newChat;
            const dot = id === activeId ? w("Yanıtlıyor", "Answering") : unread.has(id) ? w("Yeni yanıt", "New answer")
              : item.unanswered ? w("Yanıt bekliyor", "Awaiting input") : undefined;
            const trigger = <button className="rounded-md p-1.5 hover:bg-accent" disabled={running || busy || disabled}
              aria-label={w("Sohbet menüsü", "Chat menu") + " · " + title} aria-haspopup="menu"
              onClick={() => setMenu(id)}><Ellipsis size={16}/></button>;
            return <div key={id} data-chat-id={id} data-title={title} className="chat-row flex items-center rounded-lg pr-1 hover:bg-muted">
              <button className="chat-item min-w-0 flex-1 p-2 text-left" aria-current={current === id || undefined}
                aria-disabled={disabled || busy} onKeyDown={e => move(e, item)}
                onClick={() => { if (!disabled && !busy) select(id); }} title={title}>
                <span className="flex items-center gap-2">
                  <span className="truncate">{title}</span>
                  {dot && <span className="size-2 shrink-0 rounded-full bg-primary" role="status" aria-label={dot} title={dot}/>}
                </span>
                <small>{relative(format, now - updated)}</small>
              </button>
              {/* Keep only one menu mounted even for a long history. */}
              {menu !== id ? trigger : <DropdownMenu open onOpenChange={open => { if (!open) setMenu(undefined); }}>
                <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => setRename(item)}>{t.rename}</DropdownMenuItem>
                  <DropdownMenuItem variant="destructive" onSelect={() => setConfirm(item)}>{t.delete}</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>}
            </div>;
          })}
        </section>;
      })}
      {items?.map((item, i) => item.type === "damaged" && <p key={i} className="p-2 text-muted-foreground">{w("Hasarlı sohbet", "Damaged chat")}</p>)}
    </div>
    {rename && <Dialog open onOpenChange={value => !value && !busy && setRename(undefined)}>
      <DialogContent aria-describedby={undefined} onCloseAutoFocus={e => restoreFocus(e, rename.id)}>
        <DialogTitle>{t.rename}</DialogTitle>
        <form className="grid gap-3" onSubmit={e => {
          e.preventDefault();
          if (rename.title.trim()) void save(rename, rename.title.trim());
        }}>
          <Input aria-label={w("Sohbet adı", "Chat title")} value={rename.title} onFocus={e => e.target.select()}
            onChange={e => setRename({ ...rename, title: e.target.value })}/>
          <Button disabled={busy || !rename.title.trim()}>{t.save}</Button>
        </form>
      </DialogContent>
    </Dialog>}
    {confirm && <AlertDialog open onOpenChange={value => !value && !busy && setConfirm(undefined)}>
      <AlertDialogContent onCloseAutoFocus={e => restoreFocus(e, confirm.id)}>
        <AlertDialogHeader>
          <AlertDialogTitle>{w("Sohbet silinsin mi?", "Delete chat?")}</AlertDialogTitle>
          <AlertDialogDescription>{confirm.title} · {w("Bu işlem geri alınamaz.", "This cannot be undone.")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t.cancel}</AlertDialogCancel>
          <Button variant="destructive" disabled={busy} onClick={() => save(confirm)}>{t.delete}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>}
  </section>;
});
