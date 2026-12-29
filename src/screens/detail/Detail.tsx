import { useI18n } from "@/lib/i18n";
import { useState, type ReactNode } from "react";
import { X, CalendarDays, ExternalLink, ListChecks, Link2, MessageCircle, Pencil, Plus, Trash2 } from "lucide-react";
import { openExternal } from "@/lib/openExternal";
import { notifyError, notifyDeletion } from "@/lib/i18n/notifications";
import { ColorLabel, CompletionRing, TaskDate, TaskStar, DeadlineText, Progress, Status, Tick, useCelebration } from "@/components/common";
import { StageMenu } from "../board/ProjectList";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { projectFieldValues } from "@/lib/fields";
import { useApp } from "@/lib/state";
import type { Action, Deadline, Id, Link, Project, Task } from "@/lib/model";

function Remove({ name, description, action, back }: {
  name: string; description: string; action: Action; back?: () => void;
}) {
  const { t } = useI18n();
  const { loading, apply, undo } = useApp();
  const [open, setOpen] = useState(false);
  return <AlertDialog open={open} onOpenChange={setOpen}>
    <AlertDialogTrigger asChild>
      {back ? <Button variant="destructive"><Trash2/>{t.deleteProject}</Button> :
        <Button variant="ghost" size="icon" aria-label={t.deleteRecord(name)}><Trash2/></Button>}
    </AlertDialogTrigger>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{t.confirmDelete(name)}</AlertDialogTitle>
        <AlertDialogDescription>{description}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>{t.cancel}</AlertDialogCancel>
        <Button variant="destructive" disabled={loading} onClick={async () => {
          const token = await apply(action);
          if (token !== undefined) {
            if (token !== null) notifyDeletion(name, undo({ type: "undo_delete", token }));
            setOpen(false);
            back?.();
          }
        }}>{t.delete}</Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}

function Row({ children, edit, name, ...remove }: {
  children: ReactNode; edit: () => void; name: string; action: Action; description: string;
}) {
  const { t } = useI18n();
  return <div className="item">
    <div className="item-content">{children}</div>
    <Button variant="ghost" size="icon" aria-label={t.editRecord(name)} onClick={edit}><Pencil/></Button>
    <Remove name={name} {...remove}/>
  </div>;
}

interface TaskProps {
  project: Project;
  title: string;
  updateTitle: (value: string) => void;
}

export type ProjectEditor =
  | { type: "project"; project: Project }
  | { type: "task"; projectId: Id; task?: Task }
  | { type: "deadline"; projectId: Id; deadline?: Deadline }
  | { type: "link"; projectId: Id; link?: Link };

type Edit = (editor: ProjectEditor) => void;

function Tasks({ project: p, title, updateTitle, edit }: TaskProps & { edit: Edit }) {
  const { t } = useI18n();
  const { snapshot, apply, loading } = useApp();
  const stage = snapshot.areas.find(a => a.id === p.area_id)?.stages.find(s => s.id === p.completion_stage);
  const celebrating = useCelebration(p.tasks_done, p.tasks_total);
  return <section className="panel">
    <header><h2><ListChecks/>{t.tasks}</h2>
      <Button variant="outline" onClick={() => edit({ type: "task", projectId: p.id })}><Plus/>{t.detailedTask}</Button>
    </header>
    <form className="my-3" onSubmit={async e => {
      e.preventDefault();
      if (!title.trim() || loading) return;
      const saved = await apply({ type: "save_task", title: title.trim(), id: null, priority: "normal",
        due: null, notes: "", projects: [{ project_id: p.id, note: "" }] });
      if (saved !== undefined) updateTitle("");
    }}>
      <Input placeholder={t.quickTask} aria-label={t.quickTask}
        value={title} readOnly={loading} onChange={e => updateTitle(e.target.value)}/>
    </form>
    {p.tasks_total > 0 && p.tasks_done === p.tasks_total ? <div className="tasks-complete">
      <CompletionRing done={p.tasks_done} total={p.tasks_total} label={t.tasksCompleted} celebrating={celebrating}/>
      <div><strong>{t.projectComplete}</strong>
        {stage && <Button className="mt-2 h-auto min-h-8 whitespace-normal py-1.5" disabled={loading} onClick={() => void apply({
          type: "move_project", id: p.id, stage_id: stage.id, index: 0,
        })}>{t.moveToStage(stage.name)}</Button>}
      </div>
    </div> : <Progress project={p}/>}
    {p.tasks.map(link => {
      const task = snapshot.tasks.find(task => task.id === link.task_id)!;
      const count = task.project_ids.length;
      return <Row key={task.id} name={task.title} edit={() => edit({ type: "task", projectId: p.id, task })} action={{ type: "delete_task", id: task.id }}
        description={count > 1 ? t.deleteSharedTaskHelp(count) : t.deleteTaskHelp}>
        <div className="task-title"><Tick task={task}/><strong className={task.done_at ? "line-through" : ""}>{task.title}</strong><TaskStar task={task}/></div>
        <small>{t.priorityLabel(t.priorities[task.priority])} · {t.projectCount(count)}{task.due && <> · <TaskDate task={task}/></>}</small>
        {task.notes && <p>{task.notes}</p>}
        {link.note && <p>{t.projectNote(link.note)}</p>}
      </Row>;
    })}
    {!p.tasks.length && <p>{t.noTasksYet}</p>}
  </section>;
}

function DatesAndLinks({ project: p, edit }: { project: Project; edit: Edit }) {
  const { t } = useI18n();
  return <div className="stack">
    <section className="panel">
      <header><h2><CalendarDays/>{t.deadlines}</h2>
        <Button variant="outline" aria-label={t.addDeadline} onClick={() => edit({ type: "deadline", projectId: p.id })}><Plus/>{t.add}</Button>
      </header>
      {!p.deadlines.length && <p>{t.noDeadlinesAdded}</p>}
      {p.deadlines.map(d => <Row key={d.id} name={d.label} edit={() => edit({ type: "deadline", projectId: p.id, deadline: d })}
        action={{ type: "delete_deadline", id: d.id }} description={t.deleteDeadlineHelp}>
        <DeadlineText deadline={d}/>
      </Row>)}
    </section>
    <section className="panel">
      <header><h2><Link2/>{t.links}</h2>
        <Button variant="outline" aria-label={t.addLink} onClick={() => edit({ type: "link", projectId: p.id })}><Plus/>{t.add}</Button>
      </header>
      {!p.links.length && <p>{t.noLinksAdded}</p>}
      {p.links.map(l => <Row key={l.id} name={l.title} edit={() => edit({ type: "link", projectId: p.id, link: l })}
        action={{ type: "delete_link", id: l.id }} description={t.deleteLinkHelp}>
        <button className="external" title={l.url} onClick={() => {
          openExternal(l.url).catch(() => notifyError(t => t.linkFailed));
        }}>{l.title} <ExternalLink size={15}/></button>
      </Row>)}
    </section>
  </div>;
}

export function Detail({ project: p, back, title, updateTitle, edit }: TaskProps & { back: () => void; edit: Edit }) {
  const { t } = useI18n();
  const { snapshot } = useApp();
  const area = snapshot.areas.find(a => a.id === p.area_id)!;
  const { subtitle, colorLabel, otherValues } = projectFieldValues(area, p);
  return <div className="detail">
    <Button variant="ghost" onClick={back} className="close-project"><X/>{t.closePanel}</Button>
    <section className="panel summary">
      <header><div><h1>{p.name}</h1>
        {(subtitle || colorLabel) && <div className="identity">{subtitle}<ColorLabel name={colorLabel}/></div>}
      </div><Button variant="outline" onClick={() => edit({ type: "project", project: p })}><Pencil/>{t.editProject}</Button></header>
      <div className="identity"><Status health={p.health}/>{area.name} <StageMenu project={p}/></div>
      {!!otherValues.length && <dl className="grid gap-1">
        {otherValues.map(({ field, value }) => <div className="flex flex-wrap gap-x-2" key={field.id}>
          <dt className="font-semibold">{field.name}</dt><dd>{value}</dd>
        </div>)}
      </dl>}
      {p.waiting && <p className="waiting"><MessageCircle size={16}/>{t.waiting}
        <span className="whitespace-pre-wrap">{p.waiting}</span>
      </p>}
      {p.notes && <p>{p.notes}</p>}
    </section>
    <Tasks project={p} title={title} updateTitle={updateTitle} edit={edit}/><DatesAndLinks project={p} edit={edit}/>
    <Remove name={p.name} back={back} action={{ type: "delete_project", id: p.id }}
      description={t.deleteProjectHelp}/>
  </div>;
}
