import { useI18n } from "@/lib/i18n";
import { useDiscard } from "./useDiscard";
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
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
  const { t } = useI18n();
  const { apply, loading } = useApp();
  const { register, guard, confirmation } = useDiscard();
  const [opener] = useState(() => document.activeElement);
  const focusBeforeSave = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!loading && focusBeforeSave.current) {
      focusBeforeSave.current.focus({ preventScroll: true });
      focusBeforeSave.current = null;
    }
  }, [loading]);
  return <Dialog open onOpenChange={open => { if (!open && !loading) guard(close); }}>
    <DialogContent aria-describedby={undefined} showCloseButton={false} className="editor" onCloseAutoFocus={event => {
      const target = opener instanceof HTMLElement && opener.isConnected && opener.closest(".project-panel")
        ? opener : document.querySelector<HTMLElement>("main[inert] ~ .project-panel .close-project");
      if (target) {
        event.preventDefault();
        target.focus();
      }
    }}>
      <DialogTitle>{title}</DialogTitle>
      <form ref={register} onSubmit={async e => {
        e.preventDefault();
        if (loading) return;
        const next = action(new FormData(e.currentTarget));
        if (!next) return;
        focusBeforeSave.current = document.activeElement as HTMLElement;
        const id = await apply(next);
        if (id !== undefined) {
          close();
          if (id !== null) created?.(id);
        }
      }}>
        <fieldset className="contents" disabled={loading} inert={loading}>{children}</fieldset>
        <footer>
          <Button variant="outline" disabled={loading} type="button" onClick={() => guard(close)}>{t.cancel}</Button>
          <Button disabled={loading || disabled} type="submit">{t.save}</Button>
        </footer>
      </form>
      {confirmation}
    </DialogContent>
  </Dialog>;
}

const field = (data: FormData, key: string) => String(data.get(key) ?? "").trim();

export function ProjectForm({ project: p, areaId, stageId, ...props }: FormProps & { project?: Project; areaId: Id; stageId?: Id }) {
  const { t } = useI18n();
  const { snapshot } = useApp();
  const [area, setArea] = useState(areaId);
  const selected = snapshot.areas.find(a => a.id === area)!;
  const { stages, fields } = selected;
  const [values, setValues] = useState<Record<Id, string>>(() => Object.fromEntries(
    p?.values.map(({ field_id, value }) => [field_id, value]) ?? []
  ));
  return <Editor {...props} title={p ? t.editProject : t.newProject} action={data => ({
    type: "save_project", id: p?.id ?? null, area_id: area, stage_id: Number(field(data, "stage")),
    name: field(data, "name"), values: fields.flatMap(({ id }) => {
      const value = values[id]?.trim();
      return value ? [{ field_id: id, value }] : [];
    }),
    notes: field(data, "notes"), waiting: String(data.get("waiting") ?? ""),
  })}>
    <label>{t.projectName}<Input name="name" required defaultValue={p?.name}/></label>
    <SelectField label={t.area} name="area" value={String(area)} disabled={!!p || snapshot.areas.length === 1}
      onValueChange={value => setArea(Number(value))}
      options={snapshot.areas.map(a => ({ value: String(a.id), label: a.name }))}/>
    <input type="hidden" name="fieldDrafts" value={JSON.stringify(Object.entries(values).filter(([, value]) => value))}/>
    {!!fields.length && <div className="pair">
      {fields.map(({ id, name }) => <label key={id}>{name}<Input name={`field-${id}`} value={values[id] ?? ""}
        onChange={e => setValues({ ...values, [id]: e.target.value })}/></label>)}
    </div>}
    <SelectField label={t.stage} name="stage" key={area}
      defaultValue={String(p?.stage_id ?? (area === areaId ? stageId : undefined) ?? stages[0]!.id)}
      options={stages.map(s => ({ value: String(s.id), label: s.name,
        content: <StagePill stages={stages} id={s.id}/> }))}/>
    <label>{t.expectedReply}<Textarea name="waiting" defaultValue={p?.waiting}/></label>
    <label>{t.notes}<Textarea name="notes" defaultValue={p?.notes}/></label>
  </Editor>;
}

export function TaskForm({ projectId, task, close }: FormProps & { projectId: Id; task?: Task }) {
  const { t } = useI18n();
  const { snapshot } = useApp();
  const [query, setQuery] = useState("");
  const [due, setDue] = useState(task?.due ?? "");
  const [selected, setSelected] = useState(task?.project_ids ?? [projectId]);
  const [notes, setNotes] = useState<Record<Id, string>>(() => Object.fromEntries(
    snapshot.projects.map(p => [p.id, p.tasks.find(link => link.task_id === task?.id)?.note ?? ""])
  ));
  const visible = snapshot.projects.filter(p => [p.name, ...p.values.map(v => v.value)].some(matcher(query)));
  return <Editor close={close} title={task ? t.editTask : t.newTask} disabled={!selected.length}
    action={data => ({
      type: "save_task", id: task?.id ?? null, title: field(data, "title"), notes: field(data, "notes"),
      priority: field(data, "priority") as Priority, due: field(data, "due") || null,
      projects: selected.map(project_id => ({ project_id, note: notes[project_id] ?? "" })),
    })}>
    <label>{t.taskName}<Input name="title" required defaultValue={task?.title}/></label>
    <div className="pair">
      <SelectField label={t.priority} name="priority" defaultValue={task?.priority ?? "normal"}
        options={Object.entries(t.priorities).map(([value, label]) => ({ value, label,
          content: <span className="priority-option" data-priority={value}>{label}</span> }))}/>
      <DateField label={t.dueDate} name="due" value={due} onChange={setDue} today={snapshot.local_date}/>
    </div>
    <label>{t.notes}<Textarea name="notes" defaultValue={task?.notes}/></label>
    <input type="hidden" name="linked" value={JSON.stringify([...selected].sort((a, b) => a - b))}/>
    <input type="hidden" name="linkNotes" value={JSON.stringify(notes)}/>
    <fieldset>
      <legend>{t.linkedProjects(selected.length)}</legend>
      <Input type="search" aria-label={t.searchProjects} placeholder={t.searchProjectDetails}
        value={query} onChange={e => setQuery(e.target.value)}/>
      <div className="checklist">
        {visible.map(p => {
          const { subtitle } = projectFieldValues(snapshot.areas.find(a => a.id === p.area_id)!, p);
          return <div key={p.id}>
            <label className="check"><Checkbox checked={selected.includes(p.id)}
              onCheckedChange={checked => setSelected(ids => checked === true ? [...ids, p.id] : ids.filter(id => id !== p.id))}/>
              {[p.name, subtitle].filter(Boolean).join(" · ")}
            </label>
            {selected.includes(p.id) && <Input aria-label={t.noteForProject(p.name)} placeholder={t.projectNotePlaceholder}
              value={notes[p.id] ?? ""} onChange={e => setNotes({ ...notes, [p.id]: e.target.value })}/>}
          </div>;
        })}
        {!visible.length && <p>{t.noProjectFound}</p>}
      </div>
      {!selected.length && <p>{t.selectProject}</p>}
    </fieldset>
  </Editor>;
}

// IANA 2025b names and links from chrono-tz 0.10.4. Refresh with the core's chrono-tz version.
const zones = zoneData.trim().split("\n");
const zoneNames = new Set(zones);
const validTime = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;

export function DeadlineForm({ projectId, deadline: d, close }: FormProps & { projectId: Id; deadline?: Deadline }) {
  const { t } = useI18n();
  const { snapshot } = useApp();
  const id = useId();
  const storedTime = d?.time?.slice(0, 8);
  const initialTime = storedTime?.slice(0, 5) ?? "";
  const [date, setDate] = useState(d?.date ?? "");
  const [time, setTime] = useState(initialTime);
  const [zone, setZone] = useState(d?.zone ?? "");
  const [submitted, setSubmitted] = useState(false);
  const dateError = !date ? t.dateRequired : undefined;
  const timeError = time.trim() && !validTime.test(time.trim()) ? t.invalidTime : undefined;
  const zoneError = zone.trim() && !zoneNames.has(zone.trim()) ? t.invalidZone : undefined;
  return <Editor close={close} title={d ? t.editDeadline : t.addDeadline} action={data => {
    setSubmitted(true);
    if (dateError || timeError || zoneError) return null;
    const minutes = time.trim();
    return {
      type: "save_deadline", id: d?.id ?? null, project_id: projectId, label: field(data, "label"),
      date: field(data, "date"), time: minutes ? (minutes === initialTime && storedTime ? storedTime : minutes + ":00") : null,
      zone: zone.trim() || null, verified: data.has("verified"),
    };
  }}>
    <label>{t.title}<Input name="label" required defaultValue={d?.label}/></label>
    <div className="pair">
      <DateField label={t.date} name="date" value={date} onChange={setDate} today={snapshot.local_date}
        required error={submitted ? dateError : undefined}/>
      <div className="grid gap-1.5">
        <label>{t.time}<Input name="time" type="text" placeholder={t.timePlaceholder} value={time} onChange={e => setTime(e.target.value)}
          aria-invalid={submitted && !!timeError} aria-describedby={submitted && timeError ? id + "-time" : undefined}/></label>
        {submitted && timeError && <small id={id + "-time"} role="alert" className="text-destructive">{timeError}</small>}
      </div>
    </div>
    <div className="grid gap-1.5">
      <label>{t.zone}<Input name="zone" type="search" list={id + "-zones"} placeholder={t.zonePlaceholder}
        value={zone} onChange={e => setZone(e.target.value)}
        aria-invalid={submitted && !!zoneError} aria-describedby={submitted && zoneError ? id + "-zone" : undefined}/></label>
      <datalist id={id + "-zones"}>{zones.map(zone => <option value={zone} key={zone}/>)}</datalist>
      {submitted && zoneError && <small id={id + "-zone"} role="alert" className="text-destructive">{zoneError}</small>}
    </div>
    <label className="check"><Checkbox name="verified" defaultChecked={d?.verified}/>{t.dateVerified}</label>
  </Editor>;
}

export function LinkForm({ projectId, link, close }: FormProps & { projectId: Id; link?: Link }) {
  const { t } = useI18n();
  return <Editor close={close} title={link ? t.editLink : t.addLink} action={data => ({
    type: "save_link", project_id: projectId, id: link?.id ?? null, title: field(data, "title"), url: field(data, "url"),
  })}>
    <label>{t.title}<Input name="title" defaultValue={link?.title} required/></label>
    <label>{t.address}<Input name="url" type="url" placeholder="https://" defaultValue={link?.url} required/></label>
  </Editor>;
}
