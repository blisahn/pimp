import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { groups, useSettings, type Group } from "@/lib/settings";
import { Checkbox } from "@/components/ui/checkbox";
import { useState, type ReactNode, type Ref } from "react";
import { ChevronUp, ChevronDown, CalendarCheck, CalendarPlus, Clock3, GraduationCap, Plus, TriangleAlert, Trophy, Users } from "lucide-react";
import { CompletionRing, dateText, TaskStar, TaskDate, Tick, useCelebration } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { Id, Task } from "@/lib/model";
import { defaultApplicationStages } from "@/lib/areas";
import { useApp } from "@/lib/state";
import { projectFieldValues } from "@/lib/fields";
import { Timeline } from "../board/Timeline";
import { deadlines, shift } from "../board/events";
import "./today.css";

type Open = (id: Id) => void;

/** What the countdown tile shows when no deadline is ahead. */
function NoDeadline({ open }: { open: Open }) {
  const { snapshot: { projects, areas } } = useApp();
  const active = projects.filter(p => p.health !== "done");
  if (!projects.length) return <div className="next-deadline empty">
    <CalendarPlus size={40}/><h2>İlk projeni eklemek için “Yeni proje” düğmesini kullan.</h2>
  </div>;
  if (!active.length) {
    const counts = new Map<string, number>();
    for (const stage of areas.flatMap(a => a.stages)) {
      const count = projects.filter(p => p.stage_id === stage.id).length;
      if (count) counts.set(stage.name, (counts.get(stage.name) ?? 0) + count);
    }
    return <div className="next-deadline empty">
      <Trophy size={40}/><h2>Bekleyen projen yok</h2>
      <p>{projects.length} projenin hepsi tamamlanmış bir aşamada.</p>
      <ul className="stage-counts">{[...counts].map(([name, count]) => <li key={name}><b>{count}</b>{name}</li>)}</ul>
    </div>;
  }
  return <div className="next-deadline empty">
    <CalendarCheck size={40}/><h2>Yaklaşan son tarih yok</h2>
    <p>Tarih eklemek için projeyi aç:</p>
    <div className="next-list">{active.slice(0, 3).map(p =>
      <button key={p.id} onClick={() => open(p.id)}><span className="truncate">{p.name}</span></button>)}</div>
  </div>;
}

function NextDeadline({ open }: { open: Open }) {
  const { snapshot: { next_deadline: next, projects, areas } } = useApp();
  const project = projects.find(p => p.id === next?.project_id);
  const deadline = project?.deadlines.find(d => d.id === next?.deadline_id);
  if (!project || !deadline) return <NoDeadline open={open}/>;

  const { subtitle } = projectFieldValues(areas.find(a => a.id === project.area_id)!, project);
  const upcoming = deadlines(projects.filter(p => p.health !== "done"))
    .filter(e => !e.deadline.passed && e.deadline.id !== deadline.id).slice(0, 3);
  return <div className="next-deadline">
    <button className="countdown-main" onClick={() => open(project.id)}>
      <span><strong>{project.name}</strong>{subtitle}</span>
      <span>{deadline.label}{!deadline.verified && " · Doğrulanmadı"}</span>
      <span className="days-left">{deadline.days_left === 0 ? <b>Bugün</b> : <><b>{deadline.days_left}</b> gün kaldı</>}</span>
      <span className="track"><span style={{ width: 100 * project.tasks_done / (project.tasks_total || 1) + "%" }}/></span>
      <span>{project.tasks_done}/{project.tasks_total} görev tamam</span>
    </button>
    {!!upcoming.length && <div className="next-list">
      <h3>Sonraki son tarihler</h3>
      {upcoming.map(({ project: p, deadline: d }) => <button key={d.id} onClick={() => open(p.id)}>
        <span className="truncate" title={p.name + " · " + d.label}>{p.name}<small>{d.label}</small></span>
        <span>{d.days_left ? d.days_left + " gün" : "Bugün"}</span>
      </button>)}
    </div>}
  </div>;
}

const weekday = new Intl.DateTimeFormat("tr-TR", { weekday: "short", timeZone: "UTC" });

function Week() {
  const { snapshot: { done_by_day: counts, local_date: today } } = useApp();
  const max = Math.max(1, ...counts);
  return <section className="panel week">
    <h2>Son 7 günde biten</h2>
    <b>{counts.reduce((sum, count) => sum + count, 0)}</b>
    <div className="week-bars">
      {counts.map((count, index) => {
        const day = shift(today, index - 6);
        const label = dateText(day) + " · " + count + " görev";
        return <span key={day} role="img" aria-label={label} title={label}>
          <i style={{ height: count ? `calc((100% - 23px) * ${.2 + .8 * count / max})` : 5, background: count ? "var(--primary)" : "var(--border)" }}/>
          {weekday.format(new Date(day))}
        </span>;
      })}
    </div>
  </section>;
}

function FocusTask({ task, ref, layoutKey }: { task: Task; ref?: Ref<HTMLDivElement>; layoutKey: string }) {
  const { snapshot, finishedId } = useApp();
  const present = useIsPresent();
  const reduced = useReducedMotion();
  const finishing = !present && !task.done_at && finishedId === task.id;
  const programs = task.project_ids.flatMap(id => {
    const project = snapshot.projects.find(p => p.id === id);
    return project ? [project.name] : [];
  });
  return <motion.div ref={ref} layout="position" layoutDependency={layoutKey}
    className={task.done_at ? "today-task finished" : "today-task"} data-finishing={finishing || undefined} aria-hidden={!present} inert={!present}
    transition={{ layout: { duration: reduced ? 0 : 0.24, ease: [0.7, 0, 0.35, 1] } }}
    variants={{ exit: (id?: Id) => id !== task.id || task.done_at ? { opacity: 0, transition: { duration: 0 } } :
      { opacity: [1, 1, 0], x: [0, 0, 12], transition: { duration: reduced ? 0 : 0.22, times: [0, 0.52, 1] } } }}
    exit="exit">
    {finishing ? <Checkbox checked tabIndex={-1}/> : <Tick task={task}/>}
    <span className="truncate" title={task.title}>{task.title}</span>
    {task.due && <small><Clock3 size={14}/><TaskDate task={task}/></small>}
    <TaskStar task={task}/>
    <small>
      <Users size={14} className="shrink-0"/>
      {programs.length === 1 ? <span className="truncate" title={programs[0]}>{programs[0]}</span> :
        <Tooltip>
          <TooltipTrigger asChild><span tabIndex={0}>{programs.length} proje</span></TooltipTrigger>
          <TooltipContent><ul>{programs.map((program, index) => <li key={index}>{program}</li>)}</ul></TooltipContent>
        </Tooltip>}
    </small>
  </motion.div>;
}

const headings = {
  starred: "Bugün için seçtiklerin", overdue: "Gecikmiş", due_today: "Bugün",
  upcoming: "Yaklaşan", done_today: "Bugün biten",
};

function TaskGroup({ group, ids }: { group: Group; ids: Id[] }) {
  const { snapshot, writeRevision, finishedId } = useApp();
  const { settings: { folded }, update } = useSettings();
  const [expanded, expand] = useState(false);
  const open = !folded.includes(group);
  const limit = group === "starred" ? Infinity : group === "upcoming" || group === "done_today" ? 3 : 5;
  const visible = expanded ? ids : ids.slice(0, limit);
  return <Collapsible open={open} onOpenChange={next =>
    update({ folded: next ? folded.filter(key => key !== group) : [...folded, group] })}>
    {!!ids.length && <h3>
      <CollapsibleTrigger className="group-toggle">
        <span className={group === "overdue" ? "late" : undefined}>{headings[group]}</span>{" "}<small>{ids.length}</small>
        {open ? <ChevronUp/> : <ChevronDown/>}
      </CollapsibleTrigger>
    </h3>}
    <CollapsibleContent>
      <AnimatePresence mode="popLayout" initial={false} custom={finishedId}>
        {visible.map(id => <FocusTask key={id} task={snapshot.tasks.find(t => t.id === id)!}
          layoutKey={`${writeRevision}:${expanded}`}/>)}
      </AnimatePresence>
      {ids.length > limit && <Button variant="ghost" aria-expanded={expanded} onClick={() => expand(!expanded)}>
        {expanded ? "Daha az göster" : group === "done_today" ? "Tüm bitenleri göster" : `Tümünü göster (${ids.length})`}
      </Button>}
    </CollapsibleContent>
  </Collapsible>;
}

function Tasks() {
  const { snapshot: { today, starred_done_today: done, done_today, tasks } } = useApp();
  const total = done + today.starred.length;
  const celebrating = useCelebration(done, total);
  return <section className="panel today">
    <header>
      <h2>{total && done === total ? "Bugün tamam, eline sağlık" : "Yapılacaklar"}</h2>
      <CompletionRing done={done} total={total} label="Bugün tamamlanan görevler" celebrating={celebrating}/>
    </header>
    {!tasks.some(t => !t.done_at) ? <p>Açık görev yok.</p> : !total && <p>Bugün bitirmek istediklerini yıldızla.</p>}
    <TooltipProvider>
      {groups.map(group => <TaskGroup key={group} group={group}
        ids={group === "done_today" ? done_today : today[group]}/>)}
    </TooltipProvider>
  </section>;
}

export function Today({ open, add, showLate }: { open: Open; add: ReactNode; showLate: () => void }) {
  const { snapshot: { projects, local_date: today } } = useApp();
  const late = projects.filter(p => p.health === "late");
  const active = projects.filter(p => p.health !== "done");
  return <>
    <header className="page-header">
      <h1>Bugün</h1><time className="mr-auto text-muted-foreground" dateTime={today}>{dateText(today)}</time>{add}
    </header>
    {!!late.length && <button className="late-notice late" onClick={() => late.length === 1 ? open(late[0]!.id) : showLate()}>
      <TriangleAlert size={17}/>{late.length === 1 ? `Gecikmiş proje · ${late[0]!.name}` : `${late.length} gecikmiş proje`}
    </button>}
    <div className="today-tiles">
      <NextDeadline open={open}/>
      <Tasks/>
      <Week/>
    </div>
    {!!active.length && <>
      <h2 className="mb-2">Önümüzdeki 12 hafta</h2>
      <div className="today-timeline"><Timeline projects={active} open={open}/></div>
    </>}
  </>;
}

export function Welcome({ start }: { start: (id: Id) => void }) {
  const { loading, apply } = useApp();
  async function create() {
    const id = await apply({ type: "create_area", name: "Yüksek Lisans", stages: defaultApplicationStages });
    if (id != null) start(id);
  }
  return <div className="centered">
    <GraduationCap size={46} className="text-primary"/>
    <h1>Hoş geldin!</h1><p>Yüksek lisans başvurularını tek yerde takip et.</p>
    <Button size="lg" disabled={loading} onClick={create}><Plus/>Yüksek Lisans alanını oluştur</Button>
  </div>;
}
