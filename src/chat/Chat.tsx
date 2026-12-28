import { useMemo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, History, LoaderCircle, PanelRight, Plus, Square, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { labelColor } from "@/components/common";
import type { ChatMessage } from "@/lib/chat";
import type { Id, Project } from "@/lib/model";
import { projectFieldValues } from "@/lib/fields";
import { useI18n } from "@/lib/i18n";
import { useSettings } from "@/lib/settings";
import { useApp, reportError } from "@/lib/state";
import { Activity, Answer } from "./Answer";
import { Changes } from "./Changes";
import { Questions } from "./Questions";
import { Earlier } from "./Earlier";
import { names, useWords } from "./words";
import { backends, ready, type Options } from "./options";
import { useConversation } from "./useConversation";
import "./chat.css";

function Reply({ item, active, configure, retry, open, latest = false, send }: {
  latest?: boolean; send?: (text: string) => void;
  item: ChatMessage; active: boolean; configure: () => void; retry?: () => void; open: (id: Id) => void;
}) {
  const [fresh] = useState(active);
  return <div className="chat-reply grid min-w-0 gap-1" data-fresh={fresh}>
    <Answer item={item} active={active} configure={configure} retry={retry}/>
    {!!item.change_ids.length && <Changes ids={item.change_ids} open={open}/>}
    {!!item.questions.length && <Questions key={JSON.stringify(item.questions)} questions={item.questions}
      latest={latest || active} send={send}/>}
  </div>;
}

export function Chat({ options, project, open, close, signal }: {
  options: Options; project?: Project; open: (id: Id) => void; close: () => void;
  signal: (value: "running" | "new" | null) => void;
}) {
  const { client, snapshot, restoring, restoreRevision } = useApp();
  const { settings: { chatOpen, docked }, update } = useSettings();
  const { t } = useI18n();
  const w = useWords();
  const { backend, status } = options;
  const { messages, partial, id, running, loading, send, select, announcement, sendError } = useConversation(options, !!chatOpen, signal);
  const [draft, setDraft] = useState("");
  const [earlier, showEarlier] = useState(false);
  const [removed, remove] = useState(false);
  const [away, setAway] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const area = snapshot.areas.find(a => a.id === project?.area_id);
  const context = removed ? undefined : project;
  const busy = running || loading || restoring;
  const changingKey = backend && options.saving[backend];
  const checking = backends.some(b => !status[b]);
  const configure = () => options.setDialog(true);
  const end = () => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  };

  useEffect(() => { if (!chatOpen) showEarlier(false); }, [chatOpen]);
  useEffect(() => remove(false), [project?.id, restoreRevision]);
  useLayoutEffect(() => {
    input.current?.focus();
    setAway(false);
  }, [chatOpen, earlier]);
  useLayoutEffect(() => setAway(false), [id]);
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = el.scrollHeight + "px";
  }, [draft, chatOpen, earlier, docked]);
  useLayoutEffect(() => {
    if (away || !content.current) return;
    end();
    const observer = new ResizeObserver(end);
    observer.observe(content.current);
    if (log.current) observer.observe(log.current);
    return () => observer.disconnect();
  }, [away, chatOpen, earlier]);
  useLayoutEffect(() => { if (!away) end(); }, [messages, partial, away]);

  function submit(text: string, name = context?.name ?? null, source?: "draft" | "card") {
    if (busy || changingKey || !text.trim()) return;
    // An unfinished check must not hold back a known choice; the turn reports a problem itself.
    if (!backend && checking) return;
    if (!backend || (status[backend] && !ready(status[backend]))) return configure();
    if (source === "draft") setDraft("");
    setAway(false);
    void send(text, name, () => { if (source !== "card") setDraft(current => current ? text + "\n" + current : text); });
    input.current?.focus();
  }

  // Streaming updates only the partial reply, leaving the transcript untouched.
  const rows = useMemo(() => messages.map((item, index) => {
    const previous = messages[index - 1];
    const key = index;
    return item.role === "user" ? <div key={key} data-fresh={running && index === messages.length - 1} className="max-w-[88%] justify-self-end">
      {item.context && <small className="mb-1 block text-right">{item.context}</small>}
      <p className="rounded-2xl bg-muted px-3 py-2 whitespace-pre-wrap">{item.text}</p>
    </div> : <Reply key={key} item={item} active={false} configure={configure} open={open}
      latest={index === messages.length - 1}
      send={!busy && !changingKey && index === messages.length - 1 ? text => submit(text, context?.name ?? null, "card") : undefined}
      retry={!busy && !changingKey && previous ? () => submit(previous.text, previous.context) : undefined}/>;
  }), [messages, busy, changingKey, options, open, running, context]);

  if (!chatOpen) return null;
  const suggestions = context ? [
    w("Son tarihi resmi sayfadan kontrol et", "Check the deadline on the official page"),
    w("Gerekli belgeleri görev olarak ekle", "Add required documents as tasks"),
    w("Sırada ne var?", "What's next?"),
  ] : [
    w("Bu hafta önceliklerim neler?", "What are my priorities this week?"),
    w("Hangi başvurular birbirine yakın?", "Which applications are close together?"),
    w("Bugün için en yakın üç görevi göster", "Show the next three tasks for today"),
  ];
  const title = w("Sohbet", "Chat");
  const past = w("Önceki sohbetler", "Earlier chats");
  const dock = docked ? w("Pencereye taşı", "Undock") : w("Sabitle", "Dock");
  const prompt = w("Sor ya da yaptır", "Ask or request a change");

  return <aside className="chat" aria-label={title} data-docked={!!docked}
    onKeyDown={e => {
      if (e.key === "Escape" && !e.nativeEvent.isComposing && !e.defaultPrevented && e.currentTarget.contains(e.target as Node)) close();
    }}>
    <header className="flex items-center gap-1 border-b px-3 py-2">
      <strong className="mr-auto truncate">{earlier ? past : title}</strong>
      <Button size="icon" variant="ghost" title={past} aria-label={past} aria-pressed={earlier}
        disabled={busy} onClick={() => showEarlier(!earlier)}><History/></Button>
      <Button size="icon" variant="ghost" title={w("Yeni sohbet", "New chat")} aria-label={w("Yeni sohbet", "New chat")} disabled={busy}
        onClick={() => { void select(); showEarlier(false); input.current?.focus(); }}><Plus/></Button>
      <Button size="icon" variant="ghost" title={dock} aria-label={dock} onClick={() => update({ docked: !docked })}><PanelRight/></Button>
      <Button size="icon" variant="ghost" aria-label={t.close} onClick={close}><X/></Button>
    </header>
    {earlier ? <Earlier current={id} select={next => { void select(next); showEarlier(false); }} reset={() => select()}/> : <>
      <div role="log" aria-live="polite" ref={log} className="min-h-0 flex-1 overflow-auto"
        onScroll={e => {
          const el = e.currentTarget;
          setAway(el.scrollHeight - el.scrollTop - el.clientHeight > 24);
        }}>
        <div aria-live="off" ref={content} className="grid grid-cols-1 gap-5 p-4">
          {!messages.length && !busy && <div className="grid justify-items-start gap-2 py-4">
            <strong className="mb-1">{w("Nereden başlayalım?", "Where shall we start?")}</strong>
            {suggestions.map(text => <Button key={text} variant="outline" className="h-auto whitespace-normal py-2 text-left"
              onClick={() => submit(text)}>{text}</Button>)}
          </div>}
          {partial ? [...rows, <Reply key={messages.length} item={partial} active configure={configure} open={open}/>] : rows}
          {running && !partial && <Activity text=""/>}
          {busy && !running && <small className="flex items-center gap-2"><LoaderCircle className="motion-safe:animate-spin" size={16}/>
            {t.loading}</small>}
        </div>
        <div className="sr-only" aria-atomic="true">{announcement}</div>
      </div>
      {away && <Button className="self-center" size="sm" variant="outline"
        onClick={() => { end(); setAway(false); }}><ArrowDown/>{w("Sona git", "To the end")}</Button>}
      <div className="m-3 grid grid-cols-1 gap-2 rounded-2xl border bg-background p-3 focus-within:border-ring">
        {sendError && <p role="alert">{w(...sendError)}</p>}
        {context && <button className="flex max-w-full min-w-0 items-center gap-2 justify-self-start rounded-full bg-muted px-2 py-1"
          aria-label={w("Projeyi kaldır", "Remove project") + " " + context.name} onClick={() => remove(true)}>
          <i className="size-2 shrink-0 rounded-full" style={{ background: labelColor(area && projectFieldValues(area, context).colorLabel) }}/>
          <span className="truncate">{context.name}</span><X size={14}/>
        </button>}
        <textarea ref={input} aria-label={prompt} placeholder={prompt} rows={1} value={draft}
          className="max-h-28 min-h-6 w-full resize-none" onChange={e => setDraft(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
              e.preventDefault();
              submit(draft, context?.name ?? null, "draft");
            }
          }}/>
        <div className="flex items-center gap-2">
          <select className="min-w-0 rounded-lg" aria-label={w("Asistan", "Assistant")}
            value={backend ?? ""} onChange={e => {
              const choice = backends.find(b => b === e.target.value);
              if (choice) update({ backend: choice });
              else configure();
            }}>
            {!backend && <option value="" disabled>{w("Asistan seç", "Choose assistant")}</option>}
            {backends.filter(b => b === backend || (ready(status[b]) && !options.saving[b])).map(b =>
              <option key={b} value={b}>{names[b]}{b.endsWith("_api") && w(" · ücretli", " · billed")}</option>)}
            <option value="settings">{t.settings}…</option>
          </select>
          {changingKey || (checking && !(backend && ready(status[backend]))) ? <small>{w("Kontrol ediliyor…", "Checking…")}</small> :
            (!backend || !ready(status[backend])) && <Button size="sm" variant="ghost" onClick={configure}>{t.settings}</Button>}
          <Button size="icon" className="ml-auto rounded-full" disabled={!running && (busy || changingKey || !draft.trim())}
            aria-label={running ? w("Durdur", "Stop") : w("Gönder", "Send")}
            onClick={() => running ? client.chatCancel().catch(reportError) : submit(draft, context?.name ?? null, "draft")}>
            {running ? <Square fill="currentColor"/> : <ArrowUp/>}
          </Button>
        </div>
      </div>
    </>}
  </aside>;
}
