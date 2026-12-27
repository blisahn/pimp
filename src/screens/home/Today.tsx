import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";
import { Checkbox } from "@/components/ui/checkbox";
import { useState, type ReactNode, type Ref } from "react";
import { CalendarCheck, CalendarPlus, Clock3, GraduationCap, Plus, TriangleAlert, Trophy, Users } from "lucide-react";
import { CompletionRing, dateText, Tick, useCelebration } from "@/components/common";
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
  const { snapshot: { done_by_day: counts, today } } = useApp();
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
  const { snapshot } = useApp();
  const present = useIsPresent();
  const reduced = useReducedMotion();
  const programs = task.project_ids.flatMap(id => {
    const project = snapshot.projects.find(p => p.id === id);
    return project ? [project.name] : [];
  });
  return <motion.div ref={ref} layout="position" layoutDependency={layoutKey}
    className={task.done_at ? "today-task finished" : "today-task"} aria-hidden={!present} inert={!present}
    transition={{ layout: { duration: reduced ? 0 : 0.24, ease: [0.7, 0, 0.35, 1] } }}
    variants={{ exit: (background: boolean) => background ? { opacity: 0, transition: { duration: 0 } } :
      { opacity: [1, 1, 0], x: [0, 0, 12], transition: { duration: reduced ? 0 : 0.22, times: [0, 0.52, 1] } } }}
    exit="exit">
    {present ? <Tick task={task}/> : <Checkbox checked tabIndex={-1}/>}
    <span className="truncate" title={task.title}>{task.title}</span>
    {task.due && <small><Clock3 size={14}/>{dateText(task.due)}</small>}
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

function Tasks() {
  const { snapshot, writeRevision, background } = useApp();
  const [expanded, expand] = useState(false);
  const [allDone, showDone] = useState(false);
  const finished = snapshot.done_today;
  const count = snapshot.focus.length;
  const celebrating = useCelebration(finished.length, count + finished.length);
  const ids = expanded ? snapshot.focus : snapshot.focus.slice(0, 5);
  return <section className="panel today">
    <header>
      <h2>{!count && finished.length ? "Bugün tamam, eline sağlık" : "Yapılacaklar"}</h2>
      <CompletionRing done={finished.length} total={count + finished.length} label="Bugün tamamlanan görevler" celebrating={celebrating}/>
    </header>
    {!count && !finished.length && <p>Bugün için öncelikli görev yok.</p>}
    <TooltipProvider>
      <AnimatePresence mode="popLayout" initial={false} custom={background}>
        {ids.map(id => <FocusTask key={id} task={snapshot.tasks.find(t => t.id === id)!}
          layoutKey={`${writeRevision}:${expanded}`}/>)}
      </AnimatePresence>
      {count > 5 && <Button variant="ghost" aria-expanded={expanded} onClick={() => expand(!expanded)}>
        {expanded ? "Daha az göster" : `Tümünü göster (${count})`}
      </Button>}
      {!!finished.length && <>
        <div className="finished-count">Bugün biten ({finished.length})</div>
        {(allDone ? finished : finished.slice(0, 3)).map(id =>
          <FocusTask key={id} task={snapshot.tasks.find(t => t.id === id)!} layoutKey={String(writeRevision)}/>)}
        {finished.length > 3 && <Button variant="ghost" aria-expanded={allDone} onClick={() => showDone(!allDone)}>
          {allDone ? "Daha az göster" : "Tüm bitenleri göster"}
        </Button>}
      </>}
    </TooltipProvider>
  </section>;
}

export function Today({ open, add }: { open: Open; add: ReactNode }) {
  const { snapshot: { projects, today } } = useApp();
  const late = projects.find(p => p.health === "late");
  const active = projects.filter(p => p.health !== "done");
  return <>
    <header className="page-header">
      <h1>Bugün</h1><time className="mr-auto text-muted-foreground" dateTime={today}>{dateText(today)}</time>{add}
    </header>
    {late && <button className="late-notice late" onClick={() => open(late.id)}>
      <TriangleAlert size={17}/>Gecikmiş proje · {late.name}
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
