import { useI18n } from "@/lib/i18n";
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { groups, useSettings, type Group } from "@/lib/settings";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs } from "radix-ui";
import { useRef, useState, type ReactNode, type Ref } from "react";
import { ChevronUp, ChevronDown, CalendarCheck, CalendarPlus, Clock3, GraduationCap, TriangleAlert, Trophy, Users } from "lucide-react";
import { CompletionRing, TaskStar, TaskDate, Tick, useCelebration } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { Id, Task } from "@/lib/model";
import { AreaNameForm } from "./Areas";
import { useDiscard } from "@/components/forms/useDiscard";
import { useApp } from "@/lib/state";
import { projectFieldValues } from "@/lib/fields";
import { Timeline } from "../board/Timeline";
import { deadlines, shift } from "../board/events";
import "./today.css";

type Open = (id: Id) => void;

/** What the countdown tile shows when no deadline is ahead. */
function NoDeadline({ open }: { open: Open }) {
  const { t } = useI18n();
  const { snapshot: { projects, areas } } = useApp();
  const active = projects.filter(p => p.health !== "done");
  if (!projects.length) return <div className="next-deadline empty">
    <CalendarPlus size={40}/><h2>{t.firstProjectHelp}</h2>
  </div>;
  if (!active.length) {
    const counts = new Map<string, number>();
    for (const stage of areas.flatMap(a => a.stages)) {
      const count = projects.filter(p => p.stage_id === stage.id).length;
      if (count) counts.set(stage.name, (counts.get(stage.name) ?? 0) + count);
    }
    return <div className="next-deadline empty">
      <Trophy size={40}/><h2>{t.allProjectsDone}</h2>
      <p>{t.projectsInClosedStages(projects.length)}</p>
      <ul className="stage-counts">{[...counts].map(([name, count]) => <li key={name}><b>{count}</b>{name}</li>)}</ul>
    </div>;
  }
  return <div className="next-deadline empty">
    <CalendarCheck size={40}/><h2>{t.noUpcomingDeadline}</h2>
    <p>{t.addDateHelp}</p>
    <div className="next-list">{active.slice(0, 3).map(p =>
      <button key={p.id} onClick={() => open(p.id)}><span className="truncate">{p.name}</span></button>)}</div>
  </div>;
}

function NextDeadline({ open }: { open: Open }) {
  const { t } = useI18n();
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
      <span>{deadline.label}{!deadline.verified && <> · {t.unverified}</>}</span>
      <span className="days-left">{deadline.days_left === 0 ? <b>{t.today}</b> : t.daysLeftTile(deadline.days_left)}</span>
      <span className="track"><span style={{ width: 100 * project.tasks_done / (project.tasks_total || 1) + "%" }}/></span>
      <span>{t.taskProgress(project.tasks_done, project.tasks_total)}</span>
    </button>
    {!!upcoming.length && <div className="next-list">
      <h3>{t.laterDeadlines}</h3>
      {upcoming.map(({ project: p, deadline: d }) => <button key={d.id} onClick={() => open(p.id)}>
        <span className="truncate" title={p.name + " · " + d.label}>{p.name}<small>{d.label}</small></span>
        <span>{d.days_left ? t.dayCount(d.days_left) : t.today}</span>
      </button>)}
    </div>}
  </div>;
}

function Week() {
  const { t, dates } = useI18n();
  const { snapshot: { done_by_day: counts, local_date: today } } = useApp();
  const max = Math.max(1, ...counts);
  return <section className="panel week">
    <h2>{t.finishedThisWeek}</h2>
    <b>{counts.reduce((sum, count) => sum + count, 0)}</b>
    <div className="week-bars">
      {counts.map((count, index) => {
        const day = shift(today, index - 6);
        const label = t.completedOn(dates.date(day), t.taskCount(count));
        return <span key={day} role="img" aria-label={label} title={label}>
          <i style={{ height: count ? `calc((100% - 23px) * ${.2 + .8 * count / max})` : 5, background: count ? "var(--progress-fill, var(--primary))" : "var(--border)" }}/>
          {dates.shortWeekday(day)}
        </span>;
      })}
    </div>
  </section>;
}

function FocusTask({ task, ref, layoutKey }: { task: Task; ref?: Ref<HTMLDivElement>; layoutKey: string }) {
  const { t } = useI18n();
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
          <TooltipTrigger asChild><span tabIndex={0}>{t.projectCount(programs.length)}</span></TooltipTrigger>
          <TooltipContent><ul>{programs.map((program, index) => <li key={index}>{program}</li>)}</ul></TooltipContent>
        </Tooltip>}
    </small>
  </motion.div>;
}

function TaskRows({ ids }: { ids: Id[] }) {
  const { snapshot, writeRevision, finishedId } = useApp();
  const tasks = new Map(snapshot.tasks.map(task => [task.id, task]));
  return <AnimatePresence mode="popLayout" initial={false} custom={finishedId}>
    {ids.map(id => <FocusTask key={id} task={tasks.get(id)!} layoutKey={writeRevision + ":" + ids.length}/>)}
  </AnimatePresence>;
}

function TaskGroup({ group, ids }: { group: Group; ids: Id[] }) {
  const { t } = useI18n();
  const { settings: { folded }, update } = useSettings();
  const [expanded, expand] = useState(false);
  const open = !folded.includes(group);
  const limit = group === "starred" ? Infinity : 5;
  const visible = expanded ? ids : ids.slice(0, limit);
  return <Collapsible open={open} onOpenChange={next =>
    update({ folded: next ? folded.filter(key => key !== group) : [...folded, group] })}>
    {!!ids.length && <h3>
      <CollapsibleTrigger className="group-toggle">
        <span className={group === "overdue" ? "late" : undefined}>{t.groups[group]}</span>{" "}<small>{ids.length}</small>
        {open ? <ChevronUp/> : <ChevronDown/>}
      </CollapsibleTrigger>
    </h3>}
    <CollapsibleContent>
      <TaskRows ids={visible}/>
      {ids.length > limit && <Button variant="ghost" aria-expanded={expanded} onClick={() => expand(!expanded)}>
        {expanded ? t.showLess : t.showAllTasks(ids.length)}
      </Button>}
    </CollapsibleContent>
  </Collapsible>;
}

function Tasks() {
  const { t } = useI18n();
  const { snapshot: { today, starred_done_today: done, done_today, tasks } } = useApp();
  const total = done + today.starred.length;
  const celebrating = useCelebration(done, total);
  const [tab, setTab] = useState("today");
  const upcoming = useRef<HTMLButtonElement>(null);
  const count = groups.reduce((n, group) => n + today[group].length, 0);
  const tabs = [
    ["today", t.today, count],
    ["upcoming", t.groups.upcoming, today.upcoming.length],
    ["done", t.doneTab, done_today.length],
  ] as const;
  return <Tabs.Root asChild value={tab} onValueChange={setTab}>
    <section className="panel today">
      <header>
        <h2>{total && done === total ? t.todayComplete : t.toDo}</h2>
        <CompletionRing done={done} total={total} label={t.completedToday} celebrating={celebrating}/>
      </header>
      <Tabs.List aria-label={t.toDo} className="task-tabs">
        {tabs.map(([key, title, number]) => <Tabs.Trigger key={key} value={key} ref={key === "upcoming" ? upcoming : undefined}>
          {title} <span>{number}</span>
        </Tabs.Trigger>)}
      </Tabs.List>
      <TooltipProvider>
        <Tabs.Content value="today">
          {!count ? <div className="task-empty">
            {today.upcoming.length ? <>
              <p>{t.nothingToday}</p>
              <Button variant="outline" onClick={() => { setTab("upcoming"); upcoming.current?.focus(); }}>{t.seeUpcoming}</Button>
            </> : <p>{tasks.some(t => !t.done_at) ? t.starHelp : t.noOpenTasksPeriod}</p>}
          </div> : !total && <p className="pt-3">{t.starHelp}</p>}
          {groups.map(group => <TaskGroup key={group} group={group} ids={today[group]}/>)}
        </Tabs.Content>
        <Tabs.Content value="upcoming">
          <TaskRows ids={today.upcoming}/>
          {!today.upcoming.length && <p className="task-empty">{t.nothingUpcoming}</p>}
        </Tabs.Content>
        <Tabs.Content value="done">
          <TaskRows ids={done_today}/>
          {!done_today.length && <p className="task-empty">{t.nothingDone}</p>}
        </Tabs.Content>
      </TooltipProvider>
    </section>
  </Tabs.Root>;
}

export function Today({ open, add, showLate }: { open: Open; add: ReactNode; showLate: () => void }) {
  const { t, dates } = useI18n();
  const { snapshot: { projects, local_date: today } } = useApp();
  const late = projects.filter(p => p.health === "late");
  const active = projects.filter(p => p.health !== "done");
  return <>
    <header className="page-header">
      <h1>{t.today}</h1><time className="mr-auto text-muted-foreground" dateTime={today}>{dates.date(today)}</time>{add}
    </header>
    {!!late.length && <button className="late-notice late" onClick={() => late.length === 1 ? open(late[0]!.id) : showLate()}>
      <TriangleAlert size={17}/>{late.length === 1 ? t.lateProject(late[0]!.name) : t.lateProjectCount(late.length)}
    </button>}
    <div className="today-tiles">
      <NextDeadline open={open}/>
      <Tasks/>
      <Week/>
    </div>
    {!!active.length && <>
      <h2 className="mb-2">{t.nextTwelveWeeks}</h2>
      <div className="today-timeline"><Timeline projects={active} open={open}/></div>
    </>}
  </>;
}

export function Welcome({ start, editing, leave }: { start: (id: Id) => void; editing: () => void; leave: () => void }) {
  const { snapshot } = useApp();
  const { t } = useI18n();
  const discard = useDiscard();
  return <div className="centered" onChange={editing}>
    <GraduationCap size={46} className="text-primary"/>
    <h1>{t.welcome}</h1><p>{t.welcomeHelp}</p>
    <AreaNameForm {...discard} start={id => { leave(); start(id); }} close={snapshot.areas.length ? leave : undefined}/>
    {discard.confirmation}
  </div>;
}
