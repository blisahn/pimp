import { useState, type ReactNode } from "react";
import { X, CalendarDays, ExternalLink, ListChecks, Link2, MessageCircle, Pencil, Plus, Trash2 } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { toast } from "sonner";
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
import type { Action, Project } from "@/lib/model";
import { DeadlineForm, LinkForm, priorities, ProjectForm, TaskForm } from "@/components/forms/Forms";

// A fresh toast gets its own full timeout even after two quick deletions.
let deletionToast: string | number | undefined;

function Remove({ name, description, action, back }: {
  name: string; description: string; action: Action; back?: () => void;
}) {
  const { loading, apply } = useApp();
  const [open, setOpen] = useState(false);
  return <AlertDialog open={open} onOpenChange={setOpen}>
    <AlertDialogTrigger asChild>
      {back ? <Button variant="destructive"><Trash2/>Projeyi sil</Button> :
        <Button variant="ghost" size="icon" aria-label={name + " kaydını sil"}><Trash2/></Button>}
    </AlertDialogTrigger>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>“{name}” silinsin mi?</AlertDialogTitle>
        <AlertDialogDescription>{description}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Vazgeç</AlertDialogCancel>
        <Button variant="destructive" disabled={loading} onClick={async () => {
          const token = await apply(action);
          if (token !== undefined) {
            if (token !== null) {
              if (deletionToast !== undefined) toast.dismiss(deletionToast);
              deletionToast = toast.success(`“${name}” silindi`, {
                duration: 8000,
                action: { label: "Geri al", onClick: () => { void apply({ type: "undo_delete", token }); } },
              });
            }
            setOpen(false);
            back?.();
          }
        }}>Sil</Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}

function Row({ children, edit, name, ...remove }: {
  children: ReactNode; edit: () => void; name: string; action: Action; description: string;
}) {
  return <div className="item">
    <div className="item-content">{children}</div>
    <Button variant="ghost" size="icon" aria-label={name + " kaydını düzenle"} onClick={edit}><Pencil/></Button>
    <Remove name={name} {...remove}/>
  </div>;
}

interface TaskProps {
  project: Project;
  drafts: Map<number, string>;
}

function Tasks({ project: p, drafts }: TaskProps) {
  const { snapshot, apply, loading } = useApp();
  const stage = snapshot.areas.find(a => a.id === p.area_id)?.stages.find(s => s.id === p.completion_stage);
  const [title, setTitle] = useState(() => drafts.get(p.id) ?? "");
  function updateTitle(value: string) {
    if (value) drafts.set(p.id, value);
    else drafts.delete(p.id);
    setTitle(value);
  }
  const [id, setId] = useState<number | null>();
  const celebrating = useCelebration(p.tasks_done, p.tasks_total);
  return <section className="panel">
    <header><h2><ListChecks/>Görevler</h2>
      <Button variant="outline" onClick={() => setId(null)}><Plus/>Ayrıntılı ekle</Button>
    </header>
    <form className="my-3" onSubmit={async e => {
      e.preventDefault();
      if (!title.trim() || loading) return;
      const saved = await apply({ type: "save_task", title: title.trim(), id: null, priority: "normal",
        due: null, notes: "", projects: [{ project_id: p.id, note: "" }] });
      if (saved !== undefined) updateTitle("");
    }}>
      <Input placeholder="Görev ekle, Enter'a bas" aria-label="Görev ekle, Enter'a bas"
        value={title} readOnly={loading} onChange={e => updateTitle(e.target.value)}/>
    </form>
    {p.tasks_total > 0 && p.tasks_done === p.tasks_total ? <div className="tasks-complete">
      <CompletionRing done={p.tasks_done} total={p.tasks_total} label="Tamamlanan görevler" celebrating={celebrating}/>
      <div><strong>Bu projenin tüm görevleri tamam!</strong>
        {stage && <Button className="mt-2 h-auto min-h-8 whitespace-normal py-1.5" disabled={loading} onClick={() => void apply({
          type: "move_project", id: p.id, stage_id: stage.id, index: 0,
        })}>“{stage.name}” aşamasına taşı</Button>}
      </div>
    </div> : <Progress project={p}/>}
    {p.tasks.map(link => {
      const t = snapshot.tasks.find(t => t.id === link.task_id)!;
      const count = t.project_ids.length;
      return <Row key={t.id} name={t.title} edit={() => setId(t.id)} action={{ type: "delete_task", id: t.id }}
        description={count > 1 ? `Bu görev ${count} projeye bağlı. Tüm bu projelerden silinecek.` : "Bu görev silinecek."}>
        <div className="task-title"><Tick task={t}/><strong className={t.done_at ? "line-through" : ""}>{t.title}</strong><TaskStar task={t}/></div>
        <small>{priorities[t.priority]} öncelik · {count} proje{t.due && <> · <TaskDate task={t}/></>}</small>
        {t.notes && <p>{t.notes}</p>}
        {link.note && <p>Bu proje için özel not: {link.note}</p>}
      </Row>;
    })}
    {!p.tasks.length && <p>Henüz görev yok.</p>}
    {id !== undefined && <TaskForm projectId={p.id} task={snapshot.tasks.find(t => t.id === id)} close={() => setId(undefined)}/>}
  </section>;
}

function DatesAndLinks({ project: p }: { project: Project }) {
  const [dateId, setDateId] = useState<number | null>();
  const [linkId, setLinkId] = useState<number | null>();
  return <div className="stack">
    <section className="panel">
      <header><h2><CalendarDays/>Son tarihler</h2>
        <Button variant="outline" aria-label="Son tarih ekle" onClick={() => setDateId(null)}><Plus/>Ekle</Button>
      </header>
      {!p.deadlines.length && <p>Son tarih eklenmedi.</p>}
      {p.deadlines.map(d => <Row key={d.id} name={d.label} edit={() => setDateId(d.id)}
        action={{ type: "delete_deadline", id: d.id }} description="Bu son tarih silinecek.">
        <DeadlineText deadline={d}/>
      </Row>)}
    </section>
    <section className="panel">
      <header><h2><Link2/>Bağlantılar</h2>
        <Button variant="outline" aria-label="Bağlantı ekle" onClick={() => setLinkId(null)}><Plus/>Ekle</Button>
      </header>
      {!p.links.length && <p>Bağlantı eklenmedi.</p>}
      {p.links.map(l => <Row key={l.id} name={l.title} edit={() => setLinkId(l.id)}
        action={{ type: "delete_link", id: l.id }} description="Bu bağlantı silinecek.">
        <button className="external" title={l.url} onClick={() => {
          openUrl(l.url).catch(() => toast.error("Bağlantı açılamadı."));
        }}>{l.title} <ExternalLink size={15}/></button>
      </Row>)}
    </section>
    {dateId !== undefined && <DeadlineForm projectId={p.id} deadline={p.deadlines.find(d => d.id === dateId)} close={() => setDateId(undefined)}/>}
    {linkId !== undefined && <LinkForm projectId={p.id} link={p.links.find(l => l.id === linkId)} close={() => setLinkId(undefined)}/>}
  </div>;
}

export function Detail({ project: p, back, drafts }: TaskProps & { back: () => void }) {
  const { snapshot } = useApp();
  const [editing, setEditing] = useState(false);
  const area = snapshot.areas.find(a => a.id === p.area_id)!;
  const { subtitle, colorLabel, otherValues } = projectFieldValues(area, p);
  return <div className="detail">
    <Button variant="ghost" onClick={back} className="close-project"><X/>Paneli kapat</Button>
    <section className="panel summary">
      <header><div><h1>{p.name}</h1>
        {(subtitle || colorLabel) && <div className="identity">{subtitle}<ColorLabel name={colorLabel}/></div>}
      </div><Button variant="outline" onClick={() => setEditing(true)}><Pencil/>Projeyi düzenle</Button></header>
      <div className="identity"><Status health={p.health}/>{area.name} <StageMenu project={p}/></div>
      {!!otherValues.length && <dl className="grid gap-1">
        {otherValues.map(({ field, value }) => <div className="flex flex-wrap gap-x-2" key={field.id}>
          <dt className="font-semibold">{field.name}</dt><dd>{value}</dd>
        </div>)}
      </dl>}
      {p.waiting && <p className="waiting"><MessageCircle size={16}/>Yanıt bekleniyor
        <span className="whitespace-pre-wrap">{p.waiting}</span>
      </p>}
      {p.notes && <p>{p.notes}</p>}
    </section>
    <Tasks project={p} drafts={drafts}/><DatesAndLinks project={p}/>
    <Remove name={p.name} back={back} action={{ type: "delete_project", id: p.id }}
      description="Yalnızca bu projeye bağlı görevler de silinecek. Diğer projelerde kullanılan görevler korunacak."/>
    {editing && <ProjectForm project={p} areaId={p.area_id} close={() => setEditing(false)}/>}
  </div>;
}
