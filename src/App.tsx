import { useI18n } from "@/lib/i18n";
import { SettingsProvider, useSettings } from "@/lib/settings";
import { SettingsDialog } from "@/components/SettingsDialog";
import { Search, pageIds, type Page } from "@/components/Search";
import { motion, MotionConfig } from "motion/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Chat } from "./chat/Chat";
import { useChatOptions } from "./chat/options";
import { useWords } from "./chat/words";
import { MessageCircle, Plus, SearchIcon } from "lucide-react";
import { Toaster } from "@/components/ui/sonner";
import { Button } from "@/components/ui/button";
import { DeadlineForm, LinkForm, ProjectForm, TaskForm } from "@/components/forms/Forms";
import { Provider, useApp } from "@/lib/state";
import type { Health, Id } from "@/lib/model";
import { Today, Welcome } from "@/screens/home/Today";
import { Areas } from "@/screens/home/Areas";
import { Projects } from "@/screens/board/Projects";
import { Documents } from "@/screens/documents/Documents";
import { Assistants } from "@/screens/assistants/Assistants";
import { Detail, type ProjectEditor } from "@/screens/detail/Detail";

function Shell() {
  const { t } = useI18n();
  const { snapshot: { areas, projects, tasks, today }, onShowAssistants, restoreRevision, restoring } = useApp();
  const { settings, update } = useSettings();
  const options = useChatOptions();
  const w = useWords();
  const chatButton = useRef<HTMLButtonElement>(null);
  const [signal, setSignal] = useState<"running" | "new" | null>(null);
  const docked = settings.chatOpen && settings.docked;
  const [returningToChat, setReturningToChat] = useState(false);
  function closeChat() {
    setReturningToChat(true);
    update({ chatOpen: false });
    chatButton.current?.focus();
  }
  const [page, setPage] = useState<Page>("today");
  const [visited, setVisited] = useState<Page[]>(["today"]);
  const [health, setHealth] = useState<Health | null>(null);
  const [areaId, filter] = useState<Id>();
  const area = areas.find(a => a.id === areaId);
  const [id, setId] = useState<Id>();
  const project = projects.find(p => p.id === id);
  const [creating, setCreating] = useState<{ areaId: Id; stageId?: Id; revision: number }>();
  const create = (areaId?: Id, stageId?: Id) =>
    setCreating(areaId === undefined ? undefined : { areaId, stageId, revision: restoreRevision });
  const [editing, edit] = useState<{ record: ProjectEditor; revision: number }>();
  const editor = editing?.revision === restoreRevision ? editing.record : undefined;
  const closeEditor = () => edit(undefined);
  const [search, showSearch] = useState(false);
  const origin = useRef<HTMLElement | null>(null);
  const lastFocus = useRef<HTMLElement | null>(null);
  const [drafts, setDrafts] = useState<Record<Id, string>>({});
  const panel = useRef<HTMLElement>(null);
  const [narrow, setNarrow] = useState(() => matchMedia("(width < 1150px)").matches);
  const covered = narrow && !!project && !settings.chatOpen && !returningToChat;
  const restore = useRef(false);
  useEffect(() => {
    const media = matchMedia("(width < 1150px)");
    const resize = () => setNarrow(media.matches);
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);
  useLayoutEffect(() => {
    if (covered && !panel.current?.contains(document.activeElement) && !document.querySelector('[role=dialog], [role=menu], [role=alertdialog]')) {
      panel.current?.querySelector<HTMLElement>(".close-project")?.focus();
    }
    if (!project && restore.current) {
      restore.current = false;
      const target = origin.current;
      if (target?.isConnected && !target.closest("[hidden]")) target.focus({ preventScroll: true });
      else document.querySelector<HTMLElement>(".rail [aria-current]")?.focus();
    }
  }, [covered, project, id]);
  const counts: Partial<Record<Page, number>> = {
    today: today.starred.length + today.overdue.length + today.due_today.length, projects: projects.length,
    documents: tasks.filter(t => !t.done_at && t.project_ids.length > 1).length,
  };

  function navigate(next: Page, selected?: Id) {
    setVisited(prev => prev.includes(next) ? prev : [...prev, next]);
    setPage(next);
    if (selected !== areaId && health && !projects.some(p => (selected === undefined || p.area_id === selected) && p.health === health)) {
      setHealth(null);
    }
    filter(selected);
    showSearch(false);
    setId(undefined);
  }
  const navigateToAssistants = useRef(() => {});
  navigateToAssistants.current = () => navigate("assistants");
  useEffect(() => onShowAssistants(() => navigateToAssistants.current()), [onShowAssistants]);
  function open(next: Id, preview = false) {
    showSearch(false);
    origin.current = document.querySelector<HTMLElement>(".month-grid [aria-expanded=true]") ?? lastFocus.current;
    setId(next);
    if (!preview) {
      // Let the originating dialog or popover release its focus scope first.
      setTimeout(() => panel.current?.querySelector<HTMLElement>(".close-project")?.focus(), 0);
    }
  }
  function close() {
    restore.current = true;
    setId(undefined);
  }
  useEffect(() => {
    if (areaId !== undefined && !area) filter(undefined);
    if (id !== undefined && !project) close();
  }, [areaId, area, id, project]);
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (e.defaultPrevented || document.querySelector('[role=dialog], [role=alertdialog], [role=menu], [role=listbox], [data-dragging=true]')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "j") {
        e.preventDefault();
        chatButton.current?.click();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        showSearch(true);
      } else if (e.key === "Escape" && panel.current && !(e.target instanceof Element && e.target.closest(".chat"))) close();
    }
    window.addEventListener("keydown", shortcut, true);
    return () => window.removeEventListener("keydown", shortcut, true);
  }, []);

  const add = (selected?: Id) => <Button size="lg" onClick={() => create(selected ?? areas[0]?.id)}><Plus/>{t.newProject}</Button>;
  return <div className="shell" data-chat-docked={!!docked} onFocusCapture={e => {
    if (returningToChat && !chatButton.current?.contains(e.target)) setReturningToChat(false);
    if (e.currentTarget.contains(e.target) && !panel.current?.contains(e.target)) lastFocus.current = e.target;
  }}>
    <aside className="rail" inert={covered}>
      <div className="brand"><span/>{t.brand}</div>
      <button aria-label={t.search} aria-keyshortcuts="Control+k" onClick={() => showSearch(true)}><SearchIcon size={16}/>{t.search}<kbd>Ctrl K</kbd></button>
      <button ref={chatButton} aria-label={w("Sohbet", "Chat")} aria-keyshortcuts="Control+j" aria-expanded={!!settings.chatOpen}
        onClick={() => settings.chatOpen ? closeChat() : update({ chatOpen: true })}>
        <MessageCircle size={16}/>{w("Sohbet", "Chat")}
        {signal && <span className="size-2 rounded-full bg-primary" role="status"
          aria-label={signal === "running" ? w("Yanıtlıyor", "Answering") : w("Yeni yanıt", "New answer")}/>}
        <kbd>Ctrl J</kbd>
      </button>
      <nav aria-label={t.mainMenu}>
        {pageIds.map(key => <button key={key} aria-label={t.pages[key]}
          aria-describedby={counts[key] !== undefined ? "count-" + key : undefined}
          disabled={!areas.length} aria-current={areas.length && page === key && !area ? "page" : undefined} onClick={() => navigate(key)}>
          {t.pages[key]}{counts[key] !== undefined && <small id={"count-" + key}>{counts[key]}</small>}
        </button>)}
      </nav>
      <header>{t.areas}<Areas key={Number(!areas.length)} deleted={removed => { if (areaId === removed) filter(undefined); }}/></header>
      <nav aria-label={t.areas} className="areas">
        {areas.map(a => <button key={a.id} title={a.name} aria-label={a.name} aria-describedby={"area-" + a.id}
          aria-current={area === a ? "page" : undefined} onClick={() => navigate("projects", a.id)}>
          <span className="truncate">{a.name}</span><small id={"area-" + a.id}>{projects.filter(p => p.area_id === a.id).length}</small>
        </button>)}
      </nav>
      <SettingsDialog options={options} onRestored={() => setDrafts({})}/>
    </aside>
    <main inert={covered}>
      {!areas.length ? <Welcome start={create}/> : visited.map(key =>
        <motion.div className="page" key={key} hidden={page !== key} initial={{ opacity: 0 }} animate={{ opacity: Number(page === key) }}>
          {key === "today" ? <Today showLate={() => { navigate("projects"); setHealth("late"); }} open={open} add={add()}/> : key === "projects" ?
            <Projects health={health} setHealth={setHealth} area={area} clear={() => filter(undefined)} add={add(area?.id)}
              open={open} selected={project?.id} create={create}/> :
            key === "documents" ? <Documents key={restoreRevision} open={open}/> :
            <Assistants key={restoreRevision} open={open} active={page === "assistants" && !restoring}/>}
        </motion.div>)}
    </main>
    {project && <motion.aside ref={panel} className="project-panel" aria-label={t.projectDetails}
      onKeyDown={event => {
        if (!covered || event.key !== "Tab" || !event.currentTarget.contains(event.target as Node)) return;
        const items = event.currentTarget.querySelectorAll<HTMLElement>('button:enabled:not([tabindex="-1"]), input:enabled:not([type=hidden]), a[href]');
        const first = items[0], last = items[items.length - 1];
        if (event.target === (event.shiftKey ? first : last)) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }}
      key={project.id} initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }}>
      <Detail project={project} back={close} title={drafts[project.id] ?? ""}
        edit={record => edit({ record, revision: restoreRevision })}
        updateTitle={value => setDrafts(previous => ({ ...previous, [project.id]: value }))}/>
    </motion.aside>}
    <Chat options={options} project={project} open={open} close={closeChat} signal={setSignal}/>
    {creating?.revision === restoreRevision && <ProjectForm areaId={creating.areaId} stageId={creating.stageId}
      close={() => create(undefined)} created={open}/>}
    {editor?.type === "project" && <ProjectForm project={editor.project} areaId={editor.project.area_id} close={closeEditor}/>}
    {editor?.type === "task" && <TaskForm {...editor} close={closeEditor}/>}
    {editor?.type === "deadline" && <DeadlineForm {...editor} close={closeEditor}/>}
    {editor?.type === "link" && <LinkForm {...editor} close={closeEditor}/>}
    {search && <Search open={open} navigate={navigate} close={() => showSearch(false)}/>}
  </div>;
}

function Interface() {
  const { t } = useI18n();
  const { settings } = useSettings();
  return <MotionConfig reducedMotion="user" transition={{ duration: 0.19, ease: "easeOut" }}>
    <Toaster theme={settings.theme === "black" ? "dark" : settings.theme} position="bottom-right" containerAriaLabel={t.notifications}/>
    <Provider><Shell/></Provider>
  </MotionConfig>;
}

export default function App() {
  return <SettingsProvider><Interface/></SettingsProvider>;
}
