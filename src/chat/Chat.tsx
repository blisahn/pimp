import { useCallback, useMemo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Folder, History, LoaderCircle, PanelLeftOpen, PanelRight, Paperclip, Plus, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Attachment, ChatMessage } from "@/lib/chat";
import type { Id, Project } from "@/lib/model";
import { useI18n } from "@/lib/i18n";
import { shortcut } from "@/lib/platform";
import { useSettings } from "@/lib/settings";
import { useApp, reportError } from "@/lib/state";
import { Activity, Answer } from "./Answer";
import { MemoryCard } from "./MemoryCard";
import { Changes } from "./Changes";
import { Questions, type Answers } from "./Questions";
import { Earlier } from "./Earlier";
import { ModelSelect } from "./ModelSelect";
import { names, useWords } from "./words";
import { backends, ready, type Options } from "./options";
import { useConversation, type SendSource } from "./useConversation";
import { DraftAttachments, SentAttachments } from "./AttachmentCards";
import { draftLimit } from "./useAttachmentDrafts";
import { carriesFiles } from "@/lib/attachmentFrame";
import "./chat.css";

function Reply({ memory, item, active, fresh, configure, retry, open, latest = false, send, initial, remember }: {
  memory?: React.ReactNode;
  initial?: Answers; remember?: (answers: Answers) => void;
  fresh: boolean; latest?: boolean; send?: (text: string) => void;
  item: ChatMessage; active: boolean; configure: () => void; retry?: () => void; open: (id: Id) => void;
}) {
  return <div className="chat-reply grid min-w-0 gap-1" data-fresh={fresh}>
    <Answer item={item} active={active} configure={configure} retry={retry}/>
    {!!item.change_ids.length && <Changes ids={item.change_ids} open={open}/>}
    {memory}
    {!!item.questions.length && <Questions key={JSON.stringify(item.questions)} questions={item.questions}
      latest={latest || active} send={send} initial={initial} remember={remember}/>}
  </div>;
}

export function Chat({ options, project, open, page, covered }: {
  options: Options; project?: Project; open: (id: Id) => void; page: boolean; covered: boolean;
}) {
  const { client, snapshot, restoring } = useApp();
  const { settings: { chatOpen, chatListHidden = false }, update } = useSettings();
  const { t } = useI18n();
  const chatShortcut = shortcut("j");
  const w = useWords();
  const { backend, status } = options;
  const [earlier, showEarlier] = useState(false);
  const visible = page || !!chatOpen;
  const history = earlier && !page;
  const { draft, setDraft, thread, freshFrom, messages, partial, id, running, following, activeId, unread, loading,
    updateProposal, project: { project: chatProject, project_id: chatProjectId }, savedProject, setChoice, answers, readError, retryRead, copyToNew, hasNewDraft, canSelect, send, select, deleted, announcement, sendError,
    fileCards, addFiles, removeFile, filesForSend, canRetryRefusal } = useConversation(options, visible && !history && !covered, page, page ? null : project ?? null);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!loading) { setSlow(false); return; }
    const timer = setTimeout(() => setSlow(true), 180);
    return () => clearTimeout(timer);
  }, [loading]);
  const input = useRef<HTMLTextAreaElement>(null);
  const hideList = useRef<HTMLButtonElement>(null);
  const showList = useRef<HTMLButtonElement>(null);
  const focusListToggle = useRef(false);
  const toggleList = useCallback(() => {
    focusListToggle.current = true;
    update({ chatListHidden: !chatListHidden });
  }, [chatListHidden, update]);
  const picker = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const [dropHint, showDropHint] = useState(false);
  const choose = useCallback((next?: string) => {
    void select(next);
    showEarlier(false);
    if (page && !next) input.current?.focus();
  }, [select, page]);
  const [away, setAway] = useState(false);
  const positions = useRef(new Map<string, number>());
  const log = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const welcome = !readError && !messages.length && !running && (!loading || (page && !id)) && !restoring;
  const unresolved = chatProject !== null && chatProjectId === null;
  const unresolvedName = savedProject.project_id === null ? savedProject.project : null;
  const projectValue = chatProjectId !== null ? "project:" + chatProjectId : unresolved ? "keep" : "general";
  const projectLabel = (item: Project) => {
    const matches = snapshot.projects.filter(other => other.name === item.name);
    if (matches.length < 2) return item.name;
    const area = snapshot.areas.find(area => area.id === item.area_id)?.name;
    const label = area ? item.name + " · " + area : item.name;
    return matches.some(other => other.id !== item.id && other.area_id === item.area_id)
      ? label + " #" + item.id : label;
  };
  const currentProject = snapshot.projects.find(item => item.id === chatProjectId);
  const readOnly = running && !following;
  const busy = !!readError || running || loading || restoring || options.undoing;
  const editableFiles = visible && !history && !covered && !loading && !restoring && !readOnly && !readError;
  const fileLimit = draftLimit(fileCards);
  const filesWaiting = !!fileLimit || fileCards.some(card => !card.attachment);
  const busySending = busy || filesWaiting;
  const hasFiles = fileCards.some(card => card.attachment);
  const hasStoredFiles = messages.some(message => !!message.attachments?.length);
  const changingKey = backend && options.saving[backend];
  const checking = backends.some(b => !status[b]);
  const configure = () => options.configure(backend);
  const end = () => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  };

  useEffect(() => { if (page) showEarlier(false); }, [page]);
  useEffect(() => {
    const reset = () => { dragDepth.current = 0; showDropHint(false); };
    window.addEventListener("drop", reset, true);
    window.addEventListener("dragend", reset);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("drop", reset, true);
      window.removeEventListener("dragend", reset);
      window.removeEventListener("blur", reset);
    };
  }, []);
  useEffect(() => {
    if (!editableFiles) { dragDepth.current = 0; showDropHint(false); }
  }, [editableFiles]);
  useLayoutEffect(() => {
    if (!visible) return;
    if (history) document.querySelector<HTMLInputElement>(".chat-list input")?.focus();
    else input.current?.focus({ preventScroll: true });
  }, [visible, history, page]);
  useLayoutEffect(() => {
    if (!page || !focusListToggle.current) return;
    focusListToggle.current = false;
    (chatListHidden ? showList : hideList).current?.focus({ preventScroll: true });
  }, [page, chatListHidden]);

  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    // On the page the box keeps its resting height until a long draft needs more.
    el.style.height = page ? "" : "auto";
    if (page && el.scrollHeight <= el.clientHeight) return;
    el.style.height = el.scrollHeight + "px";
  }, [draft, visible, history, page]);
  useLayoutEffect(() => {
    if (history || loading || !log.current || !content.current) return;
    const position = id ? positions.current.get(id) : undefined;
    setAway(position !== undefined);
    if (position !== undefined) {
      log.current.scrollTop = position;
      return;
    }
    end();
  }, [thread, id, history, loading]);
  useLayoutEffect(() => {
    if (away || history || !content.current || !log.current) return;
    const observer = new ResizeObserver(end);
    observer.observe(content.current);
    observer.observe(log.current);
    return () => observer.disconnect();
  }, [away, history, thread]);
  useLayoutEffect(() => {
    if (!away && !(id && positions.current.has(id))) end();
  }, [messages, partial, away, id]);

  function submit(text: string, source?: SendSource, priorFiles?: Attachment[]) {
    if (busySending || changingKey || (!text.trim() && !filesForSend(source, priorFiles).length)) return;
    // An unfinished check must not hold back a known choice; the turn reports a problem itself.
    if (!backend && checking) return;
    if (!backend || (status[backend] && !ready(status[backend]))) return configure();
    if (id) positions.current.delete(id);
    setAway(false);
    void send(text, source, priorFiles);
    input.current?.focus();
  }

  const projectLabels = useMemo(() => {
    let previousProject: string | null = null;
    return messages.map((item, index) => {
      if (item.role !== "user") return null;
      const changed = item.project_changed || (item.context !== null && item.context !== previousProject);
      if (item.context !== null) previousProject = item.context;
      return index === 0 ? item.context : changed ? item.context ?? t.general : null;
    });
  }, [messages, t.general]);

  // Streaming updates only the partial reply, leaving the transcript untouched.
  const rows = useMemo(() => messages.map((item, index) => {
    const previous = messages[index - 1];
    const key = index;
    const saved = id && item.questions.length ? answers.current.get(id) : undefined;
    const fresh = freshFrom !== undefined && index >= freshFrom;
    const retrySource = item.error === "model_unavailable" || item.error === "file_rejected" ? "retry-refusal" : "retry";
    return item.role === "user" ? <div key={key} data-fresh={fresh} className="max-w-[88%] justify-self-end">
      {projectLabels[index] !== null && <small className="mb-1 block text-right">{projectLabels[index]}</small>}
      {!!item.attachments?.length && <SentAttachments files={item.attachments} visible={visible && !history && !covered}/>}
      {item.text && <p className="rounded-2xl bg-muted px-3 py-2 whitespace-pre-wrap">{previous?.questions.length && item.text.startsWith("> ")
        ? item.text.split("\n").map((line, i) => <span key={i} className={line.startsWith("> ") ? "chat-question-quote text-muted-foreground" : undefined}>{i > 0 && "\n"}{line}</span>)
        : item.text}</p>}
    </div> : <Reply key={key} fresh={fresh} item={item} active={false} configure={() => options.configure(item.backend ?? backend)} open={open}
      memory={id && item.proposal && <MemoryCard key={item.proposal.id} conversation={id} options={options}
        proposal={item.proposal} update={updateProposal}/>}
      latest={index === messages.length - 1}
      initial={saved?.index === index ? saved.values : undefined}
      remember={id && item.questions.length ? values => answers.current.set(id, { index, values }) : undefined}
      send={!busySending && !changingKey && index === messages.length - 1 ? text => submit(text, "card") : undefined}
      retry={!busySending && !changingKey && previous && (previous.text.trim() || filesForSend(retrySource, previous.attachments).length)
        && (retrySource !== "retry-refusal" || canRetryRefusal(previous.attachments))
        ? () => submit(previous.text, retrySource, previous.attachments) : undefined}/>;
  }), [messages, updateProposal, busySending, changingKey, options, open, freshFrom, chatProject, projectLabels, id, answers, fileCards, visible, history, covered, canRetryRefusal]);

  const suggestions = chatProject !== null ? [
    w("Son tarihi resmi sayfadan kontrol et", "Check the deadline on the official page"),
    w("Gerekli belgeleri görev olarak ekle", "Add required documents as tasks"),
    w("Sırada ne var?", "What's next?"),
  ] : [
    w("Bu hafta önceliklerim neler?", "What are my priorities this week?"),
    w("Hangi başvurular birbirine yakın?", "Which applications are close together?"),
    w("Bugün için en yakın üç görevi göster", "Show the next three tasks for today"),
  ];
  const title = t.pages.chat;
  const past = w("Önceki sohbetler", "Earlier chats");
  const toggleName = chatOpen ? w("Sohbeti daralt", "Collapse chat") : w("Sohbeti aç", "Expand chat");
  const prompt = w("Sor ya da yaptır", "Ask or request a change");
  const dot = running ? w("Yanıtlıyor", "Answering") : unread.size ? w("Yeni yanıt", "New answer") : undefined;
  const activityDot = dot && <span role="status" className="size-2 shrink-0 rounded-full bg-primary"
    aria-label={dot} title={dot}/>;
  const showListName = w("Sohbet listesini göster", "Show chat list");

  return <section className={page ? "chat chat-page" : "chat chat-panel"} role={page ? "main" : "complementary"}
    aria-label={title} inert={covered}
    onDragEnter={event => {
      if (!editableFiles || !carriesFiles(event.dataTransfer)) return;
      dragDepth.current++;
      showDropHint(true);
    }}
    onDragLeave={() => {
      if (dragDepth.current > 0 && --dragDepth.current === 0) showDropHint(false);
    }}
    onDragOver={event => {
      if (editableFiles && carriesFiles(event.dataTransfer)) event.dataTransfer.dropEffect = "copy";
    }}
    onDrop={event => {
      if (!editableFiles || !carriesFiles(event.dataTransfer)) return;
      addFiles(Array.from(event.dataTransfer.files));
    }}
    onPaste={event => {
      if (!editableFiles) return;
      let files = Array.from(event.clipboardData.files ?? []).filter(file => file.type.startsWith("image/"));
      if (!files.length) files = Array.from(event.clipboardData.items ?? []).flatMap(item => {
        const file = item.kind === "file" && item.type.startsWith("image/") ? item.getAsFile() : null;
        return file ? [file] : [];
      });
      if (!files.length) return;
      event.preventDefault();
      addFiles(files);
    }}>
    {editableFiles && dropHint && <div className="chat-file-drop" role="status">{t.chatFiles.drop}</div>}
    {!page && <header className="chat-header">
      {chatOpen && <>
        <strong className="mr-auto truncate">{history ? past : title}</strong>
        <Button size="icon" variant="ghost" title={past} aria-label={past} aria-pressed={history}
          onClick={() => showEarlier(!earlier)}><History/></Button>
      </>}
      <Button size="icon" className="chat-toggle" variant="ghost" aria-expanded={!!chatOpen}
        aria-keyshortcuts={chatShortcut.aria} title={toggleName + " · " + chatShortcut.label} aria-label={toggleName}
        onClick={e => { e.currentTarget.focus(); update({ chatOpen: !chatOpen }); }}><PanelRight/></Button>
      <Button size="icon" variant="ghost" title={w("Yeni sohbet", "New chat")} aria-label={w("Yeni sohbet", "New chat")}
        disabled={!canSelect || loading} onClick={() => {
          choose();
          if (!chatOpen) update({ chatOpen: true });
          else input.current?.focus();
        }}><Plus/></Button>
      {(!chatOpen || (!history && (readOnly || unread.size > 0))) && activityDot}
    </header>}
    <div className="chat-body" inert={!visible} aria-hidden={!visible}>
      {page && <div className="chat-page-list" data-hidden={chatListHidden} inert={chatListHidden} aria-hidden={chatListHidden}>
        <Earlier page current={id} select={choose} deleted={deleted} running={running}
          activeId={activeId} unread={unread} disabled={!canSelect || loading} hideButton={hideList} onHide={toggleList}/>
      </div>}
      {history && <Earlier page={false} current={id} select={choose} deleted={deleted} running={running}
        activeId={activeId} unread={unread} disabled={!canSelect || loading}/>}
      <div className="chat-thread" data-welcome={welcome} hidden={history}>
        {page && chatListHidden && <div className="chat-thread-tools flex shrink-0 items-center gap-1 px-2 pt-1">
          <Button ref={showList} size="icon" variant="ghost" title={showListName}
            aria-label={showListName} aria-expanded={false} onClick={toggleList}><PanelLeftOpen/></Button>
          {activityDot}
          <Button size="icon" variant="ghost" title={w("Yeni sohbet", "New chat")} aria-label={w("Yeni sohbet", "New chat")}
            disabled={!canSelect || loading} onClick={() => choose()}><Plus/></Button>
        </div>}
        <div role="log" aria-live="polite" ref={log} className="min-h-0 flex-1 overflow-auto"
          onScroll={e => {
            const el = e.currentTarget;
            if (history || loading) return;
            const aboveEnd = el.scrollHeight - el.scrollTop - el.clientHeight > 24;
            if (id) {
              if (aboveEnd) positions.current.set(id, el.scrollTop);
              else positions.current.delete(id);
            }
            setAway(aboveEnd);
          }}>
          <div key={thread} aria-live="off" ref={content} inert={loading} className="chat-content grid grid-cols-1 gap-5 p-4">
            {welcome && <div className="chat-welcome grid justify-items-start gap-2 py-4">
              {page && <span className="brand-mark" aria-hidden/>}
              <strong className="mb-1">{w("Nereden başlayalım?", "Where shall we start?")}</strong>
              {suggestions.map(text => <Button key={text} variant="outline" className="h-auto whitespace-normal py-2 text-left"
                onClick={() => submit(text)}>{text}</Button>)}
            </div>}
            {partial ? [...rows, <Reply key={messages.length} fresh={freshFrom !== undefined} item={partial} active configure={configure} open={open}/>] : rows}
            {following && !partial && <Activity text=""/>}
          </div>
          <div className="sr-only" aria-atomic="true">{announcement}</div>
        </div>
        {(loading && slow || restoring) && !following && <small role="status" className="chat-wait flex items-center gap-2">
          <LoaderCircle className="motion-safe:animate-spin" size={16}/>{t.loading}
        </small>}
        <div className="chat-compose m-3 grid grid-cols-1 gap-2 rounded-2xl border bg-background p-3 focus-within:border-ring">
          {away && <Button className="chat-end" size="sm" variant="outline"
            onClick={() => { if (id) positions.current.delete(id); end(); setAway(false); }}><ArrowDown/>{w("Sona git", "To the end")}</Button>}
          {readError && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
            <span>{readError === "missing" ? w("Sohbet bulunamadı.", "Chat not found.") : w("Sohbet okunamadı.", "Could not read chat.")}</span>
            <Button size="sm" variant="outline" disabled={loading || restoring} onClick={retryRead}>{t.retry}</Button>
            {readError === "missing" && (draft.trim() || fileCards.length > 0) && <Button size="sm" variant="outline" disabled={loading || restoring || running}
              onClick={copyToNew}>{hasNewDraft ? w("Yeni sohbet taslağına ekle", "Append to new chat draft")
                : w("Taslağı yeni sohbete kopyala", "Copy draft to new chat")}</Button>}
          </div>}
          {sendError && <p role="alert">{w(...sendError)}</p>}
          {backend && options.gone(backend) && <p role="status" className="text-sm text-muted-foreground">
            {w("Kayıtlı model artık yok, varsayılan kullanılıyor.", "The saved model is gone. Using the default.")}</p>}
          {readOnly && <p role="status" className="text-sm text-muted-foreground">
            {w("Başka bir sohbette yanıt hazırlanıyor.", "Waiting for a reply in another chat.")}</p>}
          <div className="chat-project">
            <Folder size={15} className="shrink-0" aria-hidden/>
            <Select disabled={busy} value={projectValue} onValueChange={value => {
              if (value === "general") setChoice(null);
              else if (value === "keep") setChoice();
              else setChoice(snapshot.projects.find(item => "project:" + item.id === value));
            }}>
              <SelectTrigger size="sm" className="chat-select" aria-label={t.project} title={t.chatProjectNext}>
                <SelectValue>{currentProject ? projectLabel(currentProject) : chatProject ?? t.general}</SelectValue>
              </SelectTrigger>
              <SelectContent align="start" sideOffset={6} className="chat-options">
                <SelectItem value="general">{t.general}</SelectItem>
                {(unresolvedName !== null || unresolved) && <SelectItem value="keep">{unresolvedName ?? chatProject}</SelectItem>}
                {!!snapshot.projects.length && <SelectSeparator/>}
                {snapshot.projects.map(item => <SelectItem key={item.id} value={"project:" + item.id}>
                  {projectLabel(item)}
                </SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {unresolved && <small className="text-muted-foreground">{t.chatProjectMemoryUnavailable}</small>}
          {!!fileCards.length && <DraftAttachments cards={fileCards} visible={visible && !history && !covered}
            remove={card => { removeFile(card); input.current?.focus({ preventScroll: true }); }}/>}
          {fileLimit && <small role="alert">{t.chatFiles.errors[fileLimit]}</small>}
          {backend?.endsWith("_api") && (hasFiles || hasStoredFiles) && <small>{t.chatFiles.apiBilling}</small>}
          {backend === "codex" && fileCards.reduce((count, card) => count + (card.attachment?.pages ?? 0), 0) > 20
            && <small>{t.chatFiles.codexPages}</small>}
          <input type="file" ref={picker} multiple hidden aria-label={t.chatFiles.add}
            onChange={event => {
              if (editableFiles) addFiles(Array.from(event.currentTarget.files ?? []));
              event.currentTarget.value = "";
            }}/>
          <textarea ref={input} readOnly={readOnly || loading} aria-label={prompt} placeholder={prompt} rows={1} value={draft}
            className="max-h-28 min-h-6 w-full resize-none" onChange={e => setDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
                e.preventDefault();
                submit(draft, "draft");
              }
            }}/>
          <div className="flex items-center gap-2">
            <Button type="button" size="icon-sm" variant="ghost" disabled={!editableFiles} aria-label={t.chatFiles.add}
              title={t.chatFiles.add} onClick={() => picker.current?.click()}><Paperclip/></Button>
            {/* Long names move the model list to its own line instead of cutting both. */}
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
              <Select value={backend ?? ""} onValueChange={value => {
                const choice = backends.find(b => b === value);
                if (choice) update({ backend: choice });
                // Let the list release the focus before the window takes it.
                else if (value) setTimeout(configure);
              }}>
                <SelectTrigger size="sm" className="chat-select" aria-label={w("Asistan", "Assistant")}>
                  <SelectValue placeholder={w("Asistan seç", "Choose assistant")}/>
                </SelectTrigger>
                <SelectContent side="top" align="start" sideOffset={6} className="chat-options">
                  {backends.filter(b => b === backend || (ready(status[b]) && !options.saving[b])).map(b =>
                    <SelectItem key={b} value={b}>{names[b]}{b.endsWith("_api") && w(" · ücretli", " · billed")}</SelectItem>)}
                  <SelectSeparator className="first:hidden"/>
                  <SelectItem value="settings">{t.settings}…</SelectItem>
                </SelectContent>
              </Select>
              {backend && (!status[backend] || ready(status[backend])) && <ModelSelect backend={backend} options={options}/>}
              {changingKey || (checking && !(backend && ready(status[backend]))) ? <small>{w("Kontrol ediliyor…", "Checking…")}</small> :
                (!backend || !ready(status[backend])) && <Button size="sm" variant="ghost" onClick={configure}>{t.settings}</Button>}
            </div>
            <Button size="icon" className="rounded-full" disabled={!following && (busySending || changingKey || (!draft.trim() && !hasFiles))}
              aria-label={following ? w("Durdur", "Stop") : w("Gönder", "Send")}
              onClick={() => following ? client.chatCancel().catch(reportError) : submit(draft, "draft")}>
              {following ? <Square fill="currentColor"/> : <ArrowUp/>}
            </Button>
          </div>
        </div>
      </div>
    </div>
  </section>;
}
