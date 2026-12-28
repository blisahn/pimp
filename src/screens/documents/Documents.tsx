import { useI18n } from "@/lib/i18n";
import { useState } from "react";
import { ChevronDown, Files, Pencil } from "lucide-react";
import { motion } from "motion/react";
import { ColorLabel, CompletionRing, TaskDate, labelColor, Tick, useCelebration } from "@/components/common";
import { TaskForm } from "@/components/forms/Forms";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Id, Project, Task } from "@/lib/model";
import { projectFieldValues } from "@/lib/fields";
import { useApp } from "@/lib/state";
import { matcher } from "@/lib/text";
import { deadlineDay } from "@/lib/deadlines";
import { deadlines } from "../board/events";
import "./documents.css";

type Open = (id: Id) => void;

function DocumentRow({ task, projects, open, edit, layoutKey }: {
  task: Task; projects: Project[]; open: Open; edit: (task: Task) => void; layoutKey: string;
}) {
  const { t, dates } = useI18n();
  const { snapshot } = useApp();
  const [expanded, expand] = useState(false);
  const first = deadlines(projects).find(e => e.project.health !== "done" && !e.deadline.passed);
  const needs = projects.map(project => ({
    project, ...projectFieldValues(snapshot.areas.find(a => a.id === project.area_id)!, project),
  }));
  return <motion.article layout="position" layoutDependency={layoutKey} className="panel document">
    <header>
      <Tick task={task}/>
      <button className="document-toggle" aria-expanded={expanded} onClick={() => expand(!expanded)}>
        <span>
          <strong className={task.done_at ? "line-through" : ""}>{task.title}</strong>
          <span className="document-meta">
            <span className="document-labels">
              {needs.map(({ project, colorLabel }) => <i key={project.id} aria-hidden="true"
                title={[project.name, colorLabel].filter(Boolean).join(" · ")} style={{ background: labelColor(colorLabel) }}/>)}
            </span>
            <span>{t.projectCount(projects.length)}</span>
            <span>{t.priorityLabel(t.priorities[task.priority])}</span>
            <TaskDate task={task}/>
          </span>
        </span>
        <span className={`first-date ${first?.project.health ?? ""}`}>{first ? <>
          <small>{t.firstDeadline}</small>
          {dates.date(deadlineDay(first.deadline))} · {first.deadline.days_left ? t.daysLeft(first.deadline.days_left) : t.today}
          <small>{first.project.name} · {first.deadline.label}{!first.deadline.verified && <> · {t.unverified}</>}</small>
        </> : t.noUpcomingDate}</span>
        <ChevronDown size={16}/>
      </button>
      <Button variant="ghost" size="icon" aria-label={t.editNamed(task.title)} onClick={() => edit(task)}><Pencil/></Button>
    </header>
    {expanded && <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }}>
      {task.notes && <p className="py-3 whitespace-pre-wrap">{task.notes}</p>}
      {needs.map(({ project: p, subtitle, colorLabel }) =>
        <div className="requirement" key={p.id}>
          <ColorLabel name={colorLabel}/>
          <button onClick={() => open(p.id)}>{p.name}{subtitle && <small>{subtitle}</small>}</button>
          <span>{p.tasks.find(link => link.task_id === task.id)?.note || t.noProjectNote}</span>
        </div>)}
    </motion.div>}
  </motion.article>;
}

function DocumentSummary({ shared }: { shared: Task[] }) {
  const { t } = useI18n();
  const finished = shared.filter(task => task.done_at);
  const links = (tasks: Task[]) => tasks.reduce((sum, task) => sum + task.project_ids.length, 0);
  const celebrating = useCelebration(finished.length, shared.length);
  const complete = !!shared.length && finished.length === shared.length;
  return <div className="document-summary" data-celebrating={celebrating || undefined}>
    <CompletionRing done={finished.length} total={shared.length} label={t.documentsCompleted} celebrating={celebrating}/>
    <div>{complete ? <>
      <h2>{t.documentsReady}</h2>
      <p>{t.documentSummaryComplete(finished.length, shared.length, links(shared))}</p>
    </> : <>
      <h2>{t.documentSummary(shared.length, links(shared))}</h2>
      <p>{t.requirementsMet(links(finished))}</p>
    </>}</div>
  </div>;
}

export function Documents({ open }: { open: Open }) {
  const { t } = useI18n();
  const { snapshot, writeRevision } = useApp();
  const [query, search] = useState("");
  const [completed, show] = useState(false);
  const [editing, edit] = useState<Task>();
  const shared = snapshot.tasks.filter(t => t.project_ids.length > 1);
  const rows = shared.map(task => ({
    task, projects: snapshot.projects.filter(p => task.project_ids.includes(p.id)),
  })).filter(({ task, projects }) => [
    task.title, task.notes, ...projects.flatMap(p => [p.name, ...p.values.map(v => v.value),
      p.tasks.find(link => link.task_id === task.id)?.note ?? ""]),
  ].some(matcher(query)))
    .sort((a, b) => b.projects.length - a.projects.length);
  const done = rows.filter(row => row.task.done_at);
  function group(finished: boolean) {
    return rows.filter(row => !!row.task.done_at === finished).map(row =>
      <DocumentRow key={row.task.id} {...row} open={open} edit={edit} layoutKey={`${writeRevision}:${query}:${completed}`}/>);
  }
  return <section className="documents">
    <header className="page-header">
      <h1>{t.documents}</h1>
      <Input type="search" className="max-w-xs bg-card" aria-label={t.searchDocuments}
        placeholder={t.searchDocumentDetails} value={query} onChange={e => search(e.target.value)}/>
    </header>
    <DocumentSummary shared={shared}/>
    {!shared.length ? <div className="centered">
      <Files size={42} className="text-primary"/>
      <h2>{t.noDocuments}</h2>
      <p>{t.sharedHelp}</p>
    </div> : !rows.length ? <p>{t.noMatchingDocuments}</p> : <>
      <h2>{t.openTasks(rows.length - done.length)}</h2>
      {group(false)}
      {!!done.length && <button className="completed-toggle" aria-expanded={completed} onClick={() => show(!completed)}>
        <ChevronDown size={17}/>{t.completedDocuments(done.length)}
      </button>}
      {completed && group(true)}
    </>}
    {editing && <TaskForm projectId={editing.project_ids[0]!} task={editing} close={() => edit(undefined)}/>}
  </section>;
}
