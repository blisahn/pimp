import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { Action, Deadline, Id, Link, Priority, Project, Task } from "@/lib/model";
import { useApp } from "@/lib/state";

interface FormProps {
  close: () => void;
  created?: (id: Id) => void;
}

function Editor({ title, children, action, close, created, disabled }: FormProps & {
  title: string; children: ReactNode; action: (data: FormData) => Action; disabled?: boolean;
}) {
  const { apply, loading } = useApp();
  return <Dialog open onOpenChange={open => { if (!open && !loading) close(); }}>
    <DialogContent aria-describedby={undefined} showCloseButton={false} className="editor">
      <DialogTitle>{title}</DialogTitle>
      <form onSubmit={async e => {
        e.preventDefault();
        const id = await apply(action(new FormData(e.currentTarget)));
        if (id !== undefined) {
          close();
          if (id !== null) created?.(id);
        }
      }}>
        {children}
        <footer>
          <Button variant="outline" disabled={loading} type="button" onClick={close}>Vazgeç</Button>
          <Button disabled={loading || disabled} type="submit">Kaydet</Button>
        </footer>
      </form>
    </DialogContent>
  </Dialog>;
}

const field = (data: FormData, key: string) => String(data.get(key) ?? "").trim();

export function ProjectForm({ project: p, areaId, ...props }: FormProps & { project?: Project; areaId: Id }) {
  const { snapshot } = useApp();
  const [area, setArea] = useState(areaId);
  const stages = snapshot.areas.find(a => a.id === area)!.stages;
  return <Editor {...props} title={p ? "Projeyi düzenle" : "Yeni proje"} action={data => ({
    type: "save_project", id: p?.id ?? null, area_id: area, stage_id: Number(field(data, "stage")),
    name: field(data, "name"), institution: field(data, "institution"), country: field(data, "country"),
    notes: field(data, "notes"), waiting: field(data, "waiting"),
  })}>
    <label>Program adı<Input name="name" required defaultValue={p?.name}/></label>
    <div className="pair">
      <label>Üniversite<Input name="institution" defaultValue={p?.institution}/></label>
      <label>Ülke<Input name="country" defaultValue={p?.country}/></label>
    </div>
    {!p && snapshot.areas.length > 1 && <label>Alan
      <select value={area} onChange={e => setArea(Number(e.target.value))}>
        {snapshot.areas.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select>
    </label>}
    <label>Aşama<select name="stage" key={area} defaultValue={p?.stage_id}>
      {stages.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
    </select></label>
    <label>Beklenen yanıt<Input name="waiting" defaultValue={p?.waiting}/></label>
    <label>Notlar<Textarea name="notes" defaultValue={p?.notes}/></label>
  </Editor>;
}

export const priorities = { high: "Yüksek", normal: "Normal", low: "Düşük" };

export function TaskForm({ projectId, task, close }: FormProps & { projectId: Id; task?: Task }) {
  const { snapshot } = useApp();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(task?.project_ids ?? [projectId]);
  const [notes, setNotes] = useState<Record<Id, string>>(() => Object.fromEntries(
    snapshot.projects.map(p => [p.id, p.tasks.find(link => link.task_id === task?.id)?.note ?? ""])
  ));
  const visible = snapshot.projects.filter(p => [p.name, p.institution, p.country].some(
    s => s.toLocaleLowerCase("tr-TR").includes(query.trim().toLocaleLowerCase("tr-TR"))
  ));
  return <Editor close={close} title={task ? "Görevi düzenle" : "Yeni görev"} disabled={!selected.length}
    action={data => ({
      type: "save_task", id: task?.id ?? null, title: field(data, "title"), notes: field(data, "notes"),
      priority: field(data, "priority") as Priority, due: field(data, "due") || null,
      projects: selected.map(project_id => ({ project_id, note: notes[project_id] ?? "" })),
    })}>
    <label>Görev adı<Input name="title" required defaultValue={task?.title}/></label>
    <div className="pair">
      <label>Öncelik<select name="priority" defaultValue={task?.priority ?? "normal"}>
        {Object.entries(priorities).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select></label>
      <label>Bitiş tarihi<Input name="due" type="date" defaultValue={task?.due ?? ""}/></label>
    </div>
    <label>Notlar<Textarea name="notes" defaultValue={task?.notes}/></label>
    <fieldset>
      <legend>Bağlı projeler ({selected.length})</legend>
      <Input type="search" aria-label="Proje ara" placeholder="Program, üniversite veya ülke ara"
        value={query} onChange={e => setQuery(e.target.value)}/>
      <div className="checklist">
        {visible.map(p => <div key={p.id}>
          <label className="check"><input type="checkbox" checked={selected.includes(p.id)}
            onChange={e => setSelected(e.target.checked ? [...selected, p.id] : selected.filter(id => id !== p.id))}/>
            {p.name}{p.institution && " · " + p.institution}
          </label>
          {selected.includes(p.id) && <Input aria-label={p.name + " için not"} placeholder="Bu projeye özel not"
            value={notes[p.id] ?? ""} onChange={e => setNotes({ ...notes, [p.id]: e.target.value })}/>}
        </div>)}
        {!visible.length && <p>Proje bulunamadı.</p>}
      </div>
      {!selected.length && <p>En az bir proje seç.</p>}
    </fieldset>
  </Editor>;
}

const zones = ["UTC", ...Intl.supportedValuesOf("timeZone")];

export function DeadlineForm({ projectId, deadline: d, close }: FormProps & { projectId: Id; deadline?: Deadline }) {
  return <Editor close={close} title={d ? "Son tarihi düzenle" : "Son tarih ekle"} action={data => {
    const time = field(data, "time");
    return {
      type: "save_deadline", id: d?.id ?? null, project_id: projectId, label: field(data, "label"),
      date: field(data, "date"), time: time.length === 5 ? time + ":00" : time || null,
      zone: field(data, "zone") || null, verified: data.has("verified"),
    };
  }}>
    <label>Başlık<Input name="label" required defaultValue={d?.label}/></label>
    <div className="pair">
      <label>Tarih<Input name="date" type="date" required defaultValue={d?.date}/></label>
      <label>Saat<Input name="time" type="time" step="1" defaultValue={d?.time ?? ""}/></label>
    </div>
    <label>Saat dilimi<Input name="zone" type="search" list="zones" placeholder="Örn. Europe/Paris" defaultValue={d?.zone ?? ""}/></label>
    <datalist id="zones">{zones.map(zone => <option value={zone} key={zone}/>)}</datalist>
    <label className="check"><input type="checkbox" name="verified" defaultChecked={d?.verified}/>Tarih doğrulandı</label>
  </Editor>;
}

export function LinkForm({ projectId, link, close }: FormProps & { projectId: Id; link?: Link }) {
  return <Editor close={close} title={link ? "Bağlantıyı düzenle" : "Bağlantı ekle"} action={data => ({
    type: "save_link", project_id: projectId, id: link?.id ?? null, title: field(data, "title"), url: field(data, "url"),
  })}>
    <label>Başlık<Input name="title" defaultValue={link?.title} required/></label>
    <label>Adres<Input name="url" type="url" placeholder="https://" defaultValue={link?.url} required/></label>
  </Editor>;
}
