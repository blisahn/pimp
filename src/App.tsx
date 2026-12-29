import { useI18n } from "@/lib/i18n";
import { shortcut } from "@/lib/platform";
import { SettingsProvider, useSettings } from "@/lib/settings";
import { SettingsDialog } from "@/components/SettingsDialog";
import { Search, pageIds, type Page } from "@/components/Search";
import { motion, MotionConfig, useReducedMotion } from "motion/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { chatTransition } from "./chat/transition";
import { Chat } from "./chat/Chat";
import { carriesFiles } from "@/lib/attachmentFrame";
import { ChatActivity, useChatOptions } from "./chat/options";
import { RailHint } from "@/components/RailHint";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Bot, CalendarDays, Files, Folders, MessageCircle, PanelLeft, Plus, SearchIcon } from "lucide-react";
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

function useNarrowerThan(width: number) {
  const query = "(width < " + width + "px)";
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const resize = () => setMatches(media.matches);
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, [query]);
  return matches;
}

const pageIcons = { today: CalendarDays, projects: Folders, documents: Files, assistants: Bot, chat: MessageCircle };

function Shell() {
  const { t } = useI18n();
  const menuShortcut = shortcut("b");
  const searchShortcut = shortcut("k");
  const { snapshot: { areas, projects, tasks, today }, onShowAssistants, restoreRevision, restoring } = useApp();
  const { settings, update } = useSettings();
  const collapsed = !!settings.menuCollapsed;
  const toggleMenu = useRef<HTMLButtonElement>(null);
  const initials = areas.map(a => Array.from(a.name.trim())[0]?.toLocaleUpperCase(settings.language) ?? "");
  const [page, setPage] = useState<Page>("today");
  const chatPage = page === "chat";
  const chatOpen = !chatPage && !!settings.chatOpen;
  const options = useChatOptions(chatPage);
  const [firstDraft, setFirstDraft] = useState(false);
  const [visited, setVisited] = useState<Page[]>(["today"]);
  const [health, setHealth] = useState<Health | null>(null);
  // The late list on Today spans every area without changing the remembered choice.
  const [everyArea, showEveryArea] = useState(false);
  const areaOf = (choice?: Id | "all") => areas.length > 1 && choice === "all" ? undefined
    : areas.find(a => a.id === choice) ?? areas[0];
  const area = areaOf(everyArea ? "all" : settings.area);
  const checkedRestore = useRef(0);
  useEffect(() => {
    if (restoring || checkedRestore.current === restoreRevision) return;
    checkedRestore.current = restoreRevision;
    if (typeof settings.area === "number" && !areas.some(a => a.id === settings.area)) update({ area: undefined });
  }, [areas, restoreRevision, restoring, settings.area, update]);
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
  const narrow = useNarrowerThan(1150);
  const overlay = useNarrowerThan(840) && chatOpen;
  const covered = narrow && !!project && !chatOpen;
  const restore = useRef(false);
  useLayoutEffect(() => {
    if (covered && !panel.current?.contains(document.activeElement) && !document.querySelector('[role=dialog], [role=menu], [role=alertdialog]')) {
      panel.current?.querySelector<HTMLElement>(".close-project")?.focus();
    }
    if (!project && restore.current) {
      restore.current = false;
      const target = origin.current;
      if (target?.isConnected && !target.closest("[hidden], [inert]")) target.focus({ preventScroll: true });
      else if (target?.closest(".chat")) document.querySelector<HTMLElement>(".chat-toggle")?.focus();
      else document.querySelector<HTMLElement>(".rail [aria-current]")?.focus();
    }
  }, [covered, project, id]);
  const counts: Partial<Record<Page, number>> = {
    today: today.starred.length + today.overdue.length + today.due_today.length, projects: projects.length,
    documents: tasks.filter(t => !t.done_at && t.project_ids.length > 1).length,
  };

  function navigate(next: Page, selected?: Id | "all") {
    if (chatPage !== (next === "chat")) chatTransition("page", () => showPage(next, selected));
    else showPage(next, selected);
  }
  function chooseArea(selected: Id | "all") {
    update({ area: selected });
    showArea(selected);
  }
  function showArea(choice?: Id | "all") {
    showEveryArea(false);
    const next = areaOf(choice);
    if (health && !projects.some(p => (!next || p.area_id === next.id) && p.health === health)) setHealth(null);
  }
  function showPage(next: Page, selected?: Id | "all") {
    if (next !== "chat") setVisited(prev => prev.includes(next) ? prev : [...prev, next]);
    setPage(next);
    if (selected !== undefined) chooseArea(selected);
    else showArea(settings.area);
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
    if (overlay) update({ chatOpen: false });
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
    if (id !== undefined && !project) close();
  }, [id, project]);
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (e.defaultPrevented || document.querySelector('[role=dialog], [role=alertdialog], [role=menu], [role=listbox], [data-dragging=true]')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        if (!e.repeat && !toggleMenu.current?.closest("[inert]")) toggleMenu.current?.click();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "j") {
        e.preventDefault();
        document.querySelector<HTMLButtonElement>(".chat-toggle")?.click();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        showSearch(true);
      } else if (e.key === "Escape" && !e.isComposing) {
        if (panel.current && !overlay && !(e.target instanceof Element && e.target.closest(".chat"))) close();
        else document.querySelector<HTMLButtonElement>('.chat-toggle[aria-expanded=true]')?.click();
      }
    }
    window.addEventListener("keydown", shortcut, true);
    return () => window.removeEventListener("keydown", shortcut, true);
  }, [overlay]);

  const add = (selected?: Id) => <Button size="lg" onClick={() => create(selected ?? areas[0]?.id)}><Plus/>{t.newProject}</Button>;
  return <ChatActivity value={options}><div className="shell" data-chat={chatPage ? "page" : chatOpen ? "open" : "strip"} onFocusCapture={e => {
    if (e.currentTarget.contains(e.target) && !panel.current?.contains(e.target)) lastFocus.current = e.target;
  }}>
    <aside className="rail" inert={covered} data-collapsed={collapsed}>
      <TooltipProvider disableHoverableContent>
        <div className="brand">
          <span className="brand-mark"/><b>{t.brand}</b>
          <button ref={toggleMenu} aria-label={collapsed ? t.expandMenu : t.collapseMenu}
            title={(collapsed ? t.expandMenu : t.collapseMenu) + " · " + menuShortcut.label}
            aria-expanded={!collapsed} aria-keyshortcuts={menuShortcut.aria}
            onClick={e => { e.currentTarget.focus(); update({ menuCollapsed: !collapsed }); }}>
            <PanelLeft size={18}/>
          </button>
        </div>
        <RailHint label={t.search + " · " + searchShortcut.label}>
          <button aria-label={t.search} aria-keyshortcuts={searchShortcut.aria} onClick={() => showSearch(true)}>
            <SearchIcon size={18}/><span>{t.search}</span><kbd>{searchShortcut.label}</kbd>
          </button>
        </RailHint>
        <nav aria-label={t.mainMenu}>
          {pageIds.map(key => {
            const Icon = pageIcons[key];
            return <RailHint key={key} label={t.pages[key]} count={counts[key]}>
              <button aria-label={t.pages[key]} aria-describedby={counts[key] !== undefined ? "count-" + key : undefined}
                disabled={!areas.length && key !== "chat" && !(chatPage && key === "today")}
                aria-current={(areas.length || chatPage) && page === key ? "page" : undefined} onClick={() => navigate(key)}>
                <Icon size={18}/><span>{t.pages[key]}</span>
                {counts[key] !== undefined && <small id={"count-" + key}>{counts[key]}</small>}
              </button>
            </RailHint>;
          })}
        </nav>
        <header><span>{t.areas}</span><Areas key={Number(!areas.length)}/></header>
        <nav aria-label={t.areas} className="areas">
          {areas.map((a, i) => {
            const count = projects.filter(p => p.area_id === a.id).length;
            const letter = initials[i]!;
            const suffix = initials.indexOf(letter) === initials.lastIndexOf(letter) ? "" :
              initials.slice(0, i + 1).filter(l => l === letter).length;
            return <RailHint key={a.id} label={a.name} count={count}>
              <button title={collapsed ? undefined : a.name} aria-label={a.name} aria-describedby={"area-" + a.id}
                aria-current={page === "projects" && area === a ? "true" : undefined} onClick={() => navigate("projects", a.id)}>
                <i aria-hidden>{letter}{suffix}</i>
                <span className="truncate">{a.name}</span><small id={"area-" + a.id}>{count}</small>
              </button>
            </RailHint>;
          })}
        </nav>
        <SettingsDialog options={options} onRestored={() => setDrafts({})}/>
      </TooltipProvider>
    </aside>
    <main hidden={chatPage} inert={covered || overlay}>
      {(!areas.length || firstDraft) && <div hidden={page !== "today" && !!areas.length} className="h-full">
        <Welcome start={create} editing={() => setFirstDraft(true)} leave={() => setFirstDraft(false)}/>
      </div>}
      {!!areas.length && visited.map(key =>
        <motion.div className="page" key={key} hidden={page !== key || (key === "today" && firstDraft)} initial={{ opacity: 0 }} animate={{ opacity: Number(page === key) }}>
          {key === "today" ? <Today showLate={() => { navigate("projects"); showEveryArea(true); setHealth("late"); }} open={open} add={add()}/> : key === "projects" ?
            <Projects health={health} setHealth={setHealth} area={area} chooseArea={chooseArea} add={add(area?.id)}
              open={open} selected={project?.id} create={create}/> :
            key === "documents" ? <Documents key={restoreRevision} open={open}/> :
            <Assistants key={restoreRevision} open={open} active={page === "assistants" && !restoring}/>}
        </motion.div>)}
    </main>
    {project && <motion.aside inert={overlay} ref={panel} className="project-panel" aria-label={t.projectDetails}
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
    <Chat page={chatPage} covered={covered && chatPage} options={options} project={project} open={open}/>
    {creating?.revision === restoreRevision && <ProjectForm areaId={creating.areaId} stageId={creating.stageId}
      close={() => create(undefined)} created={open}/>}
    {editor?.type === "project" && <ProjectForm project={editor.project} areaId={editor.project.area_id} close={closeEditor}/>}
    {editor?.type === "task" && <TaskForm {...editor} close={closeEditor}/>}
    {editor?.type === "deadline" && <DeadlineForm {...editor} close={closeEditor}/>}
    {editor?.type === "link" && <LinkForm {...editor} close={closeEditor}/>}
    {search && <Search open={open} navigate={navigate} close={() => showSearch(false)}/>}
  </div></ChatActivity>;
}

function Interface() {
  const { t } = useI18n();
  const { settings } = useSettings();
  const reduced = useReducedMotion();
  useEffect(() => {
    const preventFileNavigation = (event: DragEvent) => {
      if (carriesFiles(event.dataTransfer)) event.preventDefault();
    };
    window.addEventListener("dragover", preventFileNavigation, true);
    window.addEventListener("drop", preventFileNavigation, true);
    return () => {
      window.removeEventListener("dragover", preventFileNavigation, true);
      window.removeEventListener("drop", preventFileNavigation, true);
    };
  }, []);
  return <MotionConfig reducedMotion="user" transition={{ duration: reduced ? 0 : 0.19, ease: "easeOut" }}>
    <Toaster theme={settings.theme === "black" ? "dark" : settings.theme} position="bottom-right" containerAriaLabel={t.notifications}/>
    <Provider><Shell/></Provider>
  </MotionConfig>;
}

export default function App() {
  return <SettingsProvider><Interface/></SettingsProvider>;
}
