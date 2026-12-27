import { useState } from "react";
import { ChevronDown, Files, Pencil } from "lucide-react";
import { motion } from "motion/react";
import { ColorLabel, dateText, Tick } from "@/components/common";
import { priorities, TaskForm } from "@/components/forms/Forms";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Id, Project, Task } from "@/lib/model";
import { projectFieldValues } from "@/lib/fields";
import { useApp } from "@/lib/state";
import { deadlineDay } from "@/lib/deadlines";
import { deadlines } from "../board/events";
import "./documents.css";

type Open = (id: Id) => void;

function DocumentRow({ task, projects, open, layoutKey }: {
  task: Task; projects: Project[]; open: Open; layoutKey: string;
}) {
  const { snapshot } = useApp();
  const [expanded, expand] = useState(false);
  const [editing, edit] = useState(false);
  const first = deadlines(projects).find(e => !e.deadline.passed);
  return <motion.article layout="position" layoutDependency={layoutKey} className="panel document">
    <header>
      <Tick task={task}/>
      <button className="document-toggle" aria-expanded={expanded} onClick={() => expand(!expanded)}>
        <span>
          <strong className={task.done_at ? "line-through" : ""}>{task.title}</strong>
          <small>{priorities[task.priority]} öncelik · {task.due ? dateText(task.due) : "Bitiş tarihi yok"}</small>
        </span>
        <span className="document-count">{projects.length} proje</span>
        <span className="first-date">{first && <small>En yakın son tarih</small>}{first ? dateText(deadlineDay(first.deadline)) : "Yaklaşan tarih yok"}
          {first && <small>{first.project.name} · {first.deadline.label}</small>}
        </span>
        <ChevronDown size={16}/>
      </button>
      <Button variant="ghost" size="icon" aria-label={task.title + " düzenle"} onClick={() => edit(true)}><Pencil/></Button>
    </header>
    {expanded && <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }}>
      {task.notes && <p className="py-3 whitespace-pre-wrap">{task.notes}</p>}
      {projects.map(p => {
        const { subtitle, colorLabel } = projectFieldValues(snapshot.areas.find(a => a.id === p.area_id)!, p);
        return <div className="requirement" key={p.id}>
          <ColorLabel name={colorLabel}/>
          <button onClick={() => open(p.id)}>{p.name}{subtitle && <small>{subtitle}</small>}</button>
          <span>{p.tasks.find(link => link.task_id === task.id)?.note || "Özel not yok"}</span>
        </div>;
      })}
    </motion.div>}
    {editing && <TaskForm projectId={task.project_ids[0]!} task={task} close={() => edit(false)}/>}
  </motion.article>;
}

export function Documents({ open }: { open: Open }) {
  const { snapshot, writeRevision } = useApp();
  const [query, search] = useState("");
  const [completed, show] = useState(false);
  const shared = snapshot.tasks.filter(t => t.project_ids.length > 1);
  const term = query.trim().toLocaleLowerCase("tr-TR");
  const rows = shared.map(task => ({
    task, projects: snapshot.projects.filter(p => task.project_ids.includes(p.id)),
  })).filter(({ task, projects }) => [
    task.title, task.notes, ...projects.flatMap(p => [p.name, ...p.values.map(v => v.value),
      p.tasks.find(link => link.task_id === task.id)?.note ?? ""]),
  ].some(text => text.toLocaleLowerCase("tr-TR").includes(term)))
    .sort((a, b) => b.projects.length - a.projects.length);
  const done = rows.filter(row => row.task.done_at);
  function group(finished: boolean) {
    return rows.filter(row => !!row.task.done_at === finished).map(row =>
      <DocumentRow key={row.task.id} {...row} open={open} layoutKey={`${writeRevision}:${query}:${completed}`}/>);
  }
  return <section className="documents">
    <header className="page-header">
      <h1>Ortak belgeler</h1>
      <Input type="search" className="max-w-xs bg-white" aria-label="Ortak belgelerde ara"
        placeholder="Belge, proje veya not ara" value={query} onChange={e => search(e.target.value)}/>
    </header>
    {!shared.length ? <div className="centered">
      <Files size={42} className="text-primary"/>
      <h2>Henüz ortak belge yok</h2>
      <p>Bir görevi en az iki projeye bağladığında burada görünür. Tek seferde tümü için tamamlayabilirsin.</p>
    </div> : !rows.length ? <p>Aramana uygun belge bulunamadı.</p> : <>
      <h2>Açık görevler · {rows.length - done.length}</h2>
      {group(false)}
      {!!done.length && <button className="completed-toggle" aria-expanded={completed} onClick={() => show(!completed)}>
        <ChevronDown size={17}/>Tamamlananlar ({done.length})
      </button>}
      {completed && group(true)}
    </>}
  </section>;
}
