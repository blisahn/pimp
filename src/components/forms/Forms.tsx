import { useDiscard } from "./useDiscard";
import { useId, useState, type ReactNode } from "react";
import { StagePill } from "@/components/common";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { Action, Deadline, Id, Link, Priority, Project, Task } from "@/lib/model";
import { projectFieldValues } from "@/lib/fields";
import { useApp } from "@/lib/state";
import { matcher } from "@/lib/text";
import { SelectField } from "./SelectField";
import { DateField } from "./DateField";
import zoneData from "./iana-zones.txt?raw";

interface FormProps {
  close: () => void;
  created?: (id: Id) => void;
}

export function Editor({ title, children, action, close, created, disabled }: FormProps & {
  title: string; children: ReactNode; action: (data: FormData) => Action | null; disabled?: boolean;
}) {
  const { apply, loading } = useApp();
  const { register, guard, confirmation } = useDiscard();
  return <Dialog open onOpenChange={open => { if (!open && !loading) guard(close); }}>
    <DialogContent aria-describedby={undefined} showCloseButton={false} className="editor">
      <DialogTitle>{title}</DialogTitle>
      <form ref={register} onSubmit={async e => {
        e.preventDefault();
        const next = action(new FormData(e.currentTarget));
        if (!next) return;
        const id = await apply(next);
        if (id !== undefined) {
          close();
          if (id !== null) created?.(id);
        }
      }}>
        {children}
        <footer>
          <Button variant="outline" disabled={loading} type="button" onClick={() => guard(close)}>Vazgeç</Button>
          <Button disabled={loading || disabled} type="submit">Kaydet</Button>
        </footer>
      </form>
      {confirmation}
    </DialogContent>
  </Dialog>;
}

const field = (data: FormData, key: string) => String(data.get(key) ?? "").trim();

export function ProjectForm({ project: p, areaId, stageId, ...props }: FormProps & { project?: Project; areaId: Id; stageId?: Id }) {
  const { snapshot } = useApp();
  const [area, setArea] = useState(areaId);
  const selected = snapshot.areas.find(a => a.id === area)!;
  const { stages, fields } = selected;
  const [values, setValues] = useState<Record<Id, string>>(() => Object.fromEntries(
    p?.values.map(({ field_id, value }) => [field_id, value]) ?? []
  ));
  return <Editor {...props} title={p ? "Projeyi düzenle" : "Yeni proje"} action={data => ({
    type: "save_project", id: p?.id ?? null, area_id: area, stage_id: Number(field(data, "stage")),
    name: field(data, "name"), values: fields.flatMap(({ id }) => {
      const value = values[id]?.trim();
      return value ? [{ field_id: id, value }] : [];
    }),
    notes: field(data, "notes"), waiting: String(data.get("waiting") ?? ""),
  })}>
    <label>Proje adı<Input name="name" required defaultValue={p?.name}/></label>
    <SelectField label="Alan" name="area" value={String(area)} disabled={!!p || snapshot.areas.length === 1}
      onValueChange={value => setArea(Number(value))}
      options={snapshot.areas.map(a => ({ value: String(a.id), label: a.name }))}/>
    {!!fields.length && <div className="pair">
      {fields.map(({ id, name }) => <label key={id}>{name}<Input name={`field-${id}`} value={values[id] ?? ""}
        onChange={e => setValues({ ...values, [id]: e.target.value })}/></label>)}
    </div>}
    <SelectField label="Aşama" name="stage" key={area}
      defaultValue={String(p?.stage_id ?? (area === areaId ? stageId : undefined) ?? stages[0]!.id)}
      options={stages.map(s => ({ value: String(s.id), label: s.name,
        content: <StagePill stages={stages} id={s.id}/> }))}/>
    <label>Beklenen yanıt<Textarea name="waiting" defaultValue={p?.waiting}/></label>
    <label>Notlar<Textarea name="notes" defaultValue={p?.notes}/></label>
  </Editor>;
}

export const priorities = { high: "Yüksek", normal: "Normal", low: "Düşük" };

export function TaskForm({ projectId, task, close }: FormProps & { projectId: Id; task?: Task }) {
  const { snapshot } = useApp();
  const [query, setQuery] = useState("");
  const [due, setDue] = useState(task?.due ?? "");
  const [selected, setSelected] = useState(task?.project_ids ?? [projectId]);
  const [notes, setNotes] = useState<Record<Id, string>>(() => Object.fromEntries(
    snapshot.projects.map(p => [p.id, p.tasks.find(link => link.task_id === task?.id)?.note ?? ""])
  ));
  const visible = snapshot.projects.filter(p => [p.name, ...p.values.map(v => v.value)].some(matcher(query)));
  return <Editor close={close} title={task ? "Görevi düzenle" : "Yeni görev"} disabled={!selected.length}
    action={data => ({
      type: "save_task", id: task?.id ?? null, title: field(data, "title"), notes: field(data, "notes"),
      priority: field(data, "priority") as Priority, due: field(data, "due") || null,
      projects: selected.map(project_id => ({ project_id, note: notes[project_id] ?? "" })),
    })}>
    <label>Görev adı<Input name="title" required defaultValue={task?.title}/></label>
    <div className="pair">
      <SelectField label="Öncelik" name="priority" defaultValue={task?.priority ?? "normal"}
        options={Object.entries(priorities).map(([value, label]) => ({ value, label,
          content: <span className="priority-option" data-priority={value}>{label}</span> }))}/>
      <DateField label="Bitiş tarihi" name="due" value={due} onChange={setDue} today={snapshot.local_date}/>
    </div>
    <label>Notlar<Textarea name="notes" defaultValue={task?.notes}/></label>
    <input type="hidden" name="linked" value={JSON.stringify([...selected].sort((a, b) => a - b))}/>
    <input type="hidden" name="linkNotes" value={JSON.stringify(notes)}/>
    <fieldset>
      <legend>Bağlı projeler ({selected.length})</legend>
      <Input type="search" aria-label="Proje ara" placeholder="Proje adı veya bilgisi ara"
        value={query} onChange={e => setQuery(e.target.value)}/>
      <div className="checklist">
        {visible.map(p => {
          const { subtitle } = projectFieldValues(snapshot.areas.find(a => a.id === p.area_id)!, p);
          return <div key={p.id}>
            <label className="check"><Checkbox checked={selected.includes(p.id)}
              onCheckedChange={checked => setSelected(ids => checked === true ? [...ids, p.id] : ids.filter(id => id !== p.id))}/>
              {[p.name, subtitle].filter(Boolean).join(" · ")}
            </label>
            {selected.includes(p.id) && <Input aria-label={p.name + " için not"} placeholder="Bu projeye özel not"
              value={notes[p.id] ?? ""} onChange={e => setNotes({ ...notes, [p.id]: e.target.value })}/>}
          </div>;
        })}
        {!visible.length && <p>Proje bulunamadı.</p>}
      </div>
      {!selected.length && <p>En az bir proje seç.</p>}
    </fieldset>
  </Editor>;
}

// IANA 2025b names and links from chrono-tz 0.10.4. Refresh with the core's chrono-tz version.
const zones = zoneData.trim().split("\n");
const zoneNames = new Set(zones);
const validTime = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;

export function DeadlineForm({ projectId, deadline: d, close }: FormProps & { projectId: Id; deadline?: Deadline }) {
  const { snapshot } = useApp();
  const id = useId();
  const storedTime = d?.time?.slice(0, 8);
  const initialTime = storedTime?.slice(0, 5) ?? "";
  const [date, setDate] = useState(d?.date ?? "");
  const [time, setTime] = useState(initialTime);
  const [zone, setZone] = useState(d?.zone ?? "");
  const [submitted, setSubmitted] = useState(false);
  const dateError = !date ? "Bir tarih seçin." : undefined;
  const timeError = time.trim() && !validTime.test(time.trim()) ? "Saati 24 saat biçiminde SS:DD olarak girin." : undefined;
  const zoneError = zone.trim() && !zoneNames.has(zone.trim()) ? "Geçerli bir IANA saat dilimi girin (ör. Europe/Istanbul)." : undefined;
  return <Editor close={close} title={d ? "Son tarihi düzenle" : "Son tarih ekle"} action={data => {
    setSubmitted(true);
    if (dateError || timeError || zoneError) return null;
    const minutes = time.trim();
    return {
      type: "save_deadline", id: d?.id ?? null, project_id: projectId, label: field(data, "label"),
      date: field(data, "date"), time: minutes ? (minutes === initialTime && storedTime ? storedTime : minutes + ":00") : null,
      zone: zone.trim() || null, verified: data.has("verified"),
    };
  }}>
    <label>Başlık<Input name="label" required defaultValue={d?.label}/></label>
    <div className="pair">
      <DateField label="Tarih" name="date" value={date} onChange={setDate} today={snapshot.local_date}
        required error={submitted ? dateError : undefined}/>
      <div className="grid gap-1.5">
        <label>Saat<Input name="time" type="text" placeholder="SS:DD" value={time} onChange={e => setTime(e.target.value)}
          aria-invalid={submitted && !!timeError} aria-describedby={submitted && timeError ? id + "-time" : undefined}/></label>
        {submitted && timeError && <small id={id + "-time"} role="alert" className="text-destructive">{timeError}</small>}
      </div>
    </div>
    <div className="grid gap-1.5">
      <label>Saat dilimi<Input name="zone" type="search" list={id + "-zones"} placeholder="Örn. Europe/Paris"
        value={zone} onChange={e => setZone(e.target.value)}
        aria-invalid={submitted && !!zoneError} aria-describedby={submitted && zoneError ? id + "-zone" : undefined}/></label>
      <datalist id={id + "-zones"}>{zones.map(zone => <option value={zone} key={zone}/>)}</datalist>
      {submitted && zoneError && <small id={id + "-zone"} role="alert" className="text-destructive">{zoneError}</small>}
    </div>
    <label className="check"><Checkbox name="verified" defaultChecked={d?.verified}/>Tarih doğrulandı</label>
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
