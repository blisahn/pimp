import { useState, type ReactNode } from "react";
import { ArrowLeft, CalendarDays, ExternalLink, ListChecks, Link2, MessageCircle, Pencil, Plus, Trash2 } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { toast } from "sonner";
import { Country, dateText, Progress, StagePill, Status, Tick } from "@/components/common";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { useApp } from "@/lib/state";
import type { Action, Deadline, Project } from "@/lib/model";
import { DeadlineForm, LinkForm, priorities, ProjectForm, TaskForm } from "@/components/forms/Forms";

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
          if (await apply(action) !== undefined) {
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

function timeText(time: string) {
  return time.endsWith(":00") ? time.slice(0, 5) : time;
}

function DeadlineText({ deadline: d }: { deadline: Deadline }) {
  return <>
    <strong>{d.label}</strong>
    <p>{dateText(d.date)} · {d.time ? timeText(d.time) : "saat belirtilmemiş"} · {d.zone ?? "saat dilimi belirtilmemiş"}</p>
    {d.local && <p>Yerel saatle {dateText(d.local)} · {timeText(d.local.slice(11, 19))}</p>}
    <small className={d.verified ? "on_track" : "at_risk"}>{d.verified ? "Doğrulandı" : "Doğrulanmadı"}</small>
  </>;
}

function Tasks({ project: p }: { project: Project }) {
  const { snapshot } = useApp();
  const [id, setId] = useState<number | null>();
  return <section className="panel">
    <header><h2><ListChecks/>Görevler</h2>
      <Button variant="outline" onClick={() => setId(null)}><Plus/>Görev ekle</Button>
    </header>
    <Progress project={p}/>
    {p.tasks.map(link => {
      const t = snapshot.tasks.find(t => t.id === link.task_id)!;
      const count = t.project_ids.length;
      return <Row key={t.id} name={t.title} edit={() => setId(t.id)} action={{ type: "delete_task", id: t.id }}
        description={count > 1 ? `Bu görev ${count} projeye bağlı. Tüm bu projelerden silinecek.` : "Bu görev kalıcı olarak silinecek."}>
        <div className="task-title"><Tick task={t}/><strong className={t.done_at ? "line-through" : ""}>{t.title}</strong></div>
        <small>{priorities[t.priority]} öncelik · {count} proje{t.due && " · " + dateText(t.due)}</small>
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
        action={{ type: "delete_deadline", id: d.id }} description="Bu son tarih kalıcı olarak silinecek.">
        <DeadlineText deadline={d}/>
      </Row>)}
    </section>
    <section className="panel">
      <header><h2><Link2/>Bağlantılar</h2>
        <Button variant="outline" aria-label="Bağlantı ekle" onClick={() => setLinkId(null)}><Plus/>Ekle</Button>
      </header>
      {!p.links.length && <p>Bağlantı eklenmedi.</p>}
      {p.links.map(l => <Row key={l.id} name={l.title} edit={() => setLinkId(l.id)}
        action={{ type: "delete_link", id: l.id }} description="Bu bağlantı kalıcı olarak silinecek.">
        <button className="external" title={l.url} onClick={() => {
          openUrl(l.url).catch(() => toast.error("Bağlantı açılamadı."));
        }}>{l.title} <ExternalLink size={15}/></button>
      </Row>)}
    </section>
    {dateId !== undefined && <DeadlineForm projectId={p.id} deadline={p.deadlines.find(d => d.id === dateId)} close={() => setDateId(undefined)}/>}
    {linkId !== undefined && <LinkForm projectId={p.id} link={p.links.find(l => l.id === linkId)} close={() => setLinkId(undefined)}/>}
  </div>;
}

export function Detail({ project: p, back }: { project: Project; back: () => void }) {
  const { snapshot } = useApp();
  const [editing, setEditing] = useState(false);
  const area = snapshot.areas.find(a => a.id === p.area_id)!;
  return <div className="detail">
    <Button variant="ghost" onClick={back} autoFocus><ArrowLeft/>Genel duruma dön</Button>
    <section className="panel summary">
      <header><div><h1>{p.name}</h1>
        <div className="identity">{p.institution}<Country name={p.country}/></div>
      </div><Button variant="outline" onClick={() => setEditing(true)}><Pencil/>Projeyi düzenle</Button></header>
      <div className="identity"><Status health={p.health}/>{area.name} <StagePill stages={area.stages} id={p.stage_id}/></div>
      {p.waiting && <p className="waiting"><MessageCircle size={16}/>Yanıt bekleniyor · {p.waiting}</p>}
      {p.notes && <p>{p.notes}</p>}
    </section>
    <div className="columns"><Tasks project={p}/><DatesAndLinks project={p}/></div>
    <Remove name={p.name} back={back} action={{ type: "delete_project", id: p.id }}
      description="Yalnızca bu projeye bağlı görevler de silinecek. Diğer projelerde kullanılan görevler korunacak."/>
    {editing && <ProjectForm project={p} areaId={p.area_id} close={() => setEditing(false)}/>}
  </div>;
}
