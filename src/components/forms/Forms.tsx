import { useI18n } from "@/lib/i18n";
import { useDiscard } from "./useDiscard";
import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { StagePill } from "@/components/common";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { fieldLabel, formatFieldValue } from "@/lib/history";
import type { Action, Area, Deadline, Id, Link, Priority, Project, Snapshot, Task } from "@/lib/model";
import { projectFieldValues } from "@/lib/fields";
import { reportError, useApp } from "@/lib/state";
import { matcher } from "@/lib/text";
import { mergeDeadline, mergeFields, type MergeValue } from "./merge";
import { SelectField } from "./SelectField";
import { DateField } from "./DateField";
import zoneData from "./iana-zones.txt?raw";

interface FormProps {
  close: () => void;
  created?: (id: Id) => void;
}

export interface SafeSave<T extends Record<string, MergeValue> = Record<string, MergeValue>> {
  initial: () => T;
  current: (data: FormData) => T | null;
  fresh: (snapshot: Snapshot) => T | null;
  action: (record: T, snapshot: Snapshot) => Action;
  conflict: (key: Extract<keyof T, string>, freshValue: MergeValue, snapshot: Snapshot) => { label: string; value: string };
  takeFresh: (updates: Partial<T>, snapshot: Snapshot) => void;
  merge?: typeof mergeFields<T>;
}

interface ConflictState {
  items: { key: string; label: string; value: string }[];
  updates: Record<string, MergeValue>;
  snapshot: Snapshot;
}

export function Editor({ title, children, submit, action, expected, recheck, safeSave, close, created, disabled }: FormProps & {
  title: string;
  children: ReactNode;
  submit?: () => Promise<string | undefined>;
  action?: (data: FormData) => Action | null;
  expected?: number;
  /** After an unrelated change: the version to retry with, or undefined if this item changed too. */
  recheck?: () => Promise<number | undefined>;
  safeSave?: SafeSave;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const { apply, applyLatest, loading } = useApp();
  const { register, guard, confirmation } = useDiscard();
  const [opener] = useState(() => document.activeElement);
  const focusBeforeSave = useRef<HTMLElement | null>(null);
  const formEl = useRef<HTMLFormElement | null>(null);
  const [checking, setChecking] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const [missing, setMissing] = useState(false);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const decided = useRef<Record<string, MergeValue>>({});
  const busy = loading || checking;

  const setFormRef = useCallback((node: HTMLFormElement | null) => {
    formEl.current = node;
    register(node);
  }, [register]);

  useLayoutEffect(() => {
    if (!busy && focusBeforeSave.current) {
      focusBeforeSave.current.focus({ preventScroll: true });
      focusBeforeSave.current = null;
    }
  }, [busy]);

  async function saveChecked(safeSave: SafeSave, form: HTMLFormElement) {
    const mine = safeSave.current(new FormData(form));
    if (!mine) return;
    focusBeforeSave.current = document.activeElement as HTMLElement;
    setChecking(true);
    try {
      const id = await applyLatest(snapshot => {
        const fresh = safeSave.fresh(snapshot);
        setMissing(!fresh);
        setConflict(null);
        if (!fresh) return null;
        const merge = safeSave.merge ?? mergeFields;
        const { merged, conflicts } = merge({ ...safeSave.initial(), ...decided.current }, mine, fresh);
        if (conflicts.length) {
          setConflict({
            items: conflicts.map(({ key, fresh }) => ({ key, ...safeSave.conflict(key, fresh, snapshot) })),
            updates: Object.fromEntries(conflicts.map(({ key, fresh }) => [key, fresh])),
            snapshot,
          });
          return null;
        }
        return safeSave.action(merged, snapshot);
      });
      if (id !== undefined) close();
    } finally {
      setChecking(false);
    }
  }

  // The user has now seen these newer values, so only a still later change conflicts again.
  function decide({ updates }: ConflictState) {
    decided.current = { ...decided.current, ...updates };
    setConflict(null);
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) guard(close); }}>
    <DialogContent aria-describedby={undefined} showCloseButton={false} className="editor" onCloseAutoFocus={event => {
      const target = opener instanceof HTMLElement && opener.isConnected && opener.closest(".project-panel, .settings-window, .chat")
        ? opener : document.querySelector<HTMLElement>("main[inert] ~ .project-panel .close-project");
      if (target) {
        event.preventDefault();
        target.focus();
      }
    }}>
      <DialogTitle>{title}</DialogTitle>
      <form ref={setFormRef} onSubmit={async e => {
        e.preventDefault();
        if (busy) return;
        if (submit) {
          setChecking(true);
          setSaveError(undefined);
          const error = await submit().finally(() => setChecking(false));
          if (error) setSaveError(error);
          else close();
          return;
        }
        if (!safeSave) {
          const next = action?.(new FormData(e.currentTarget));
          if (!next) return;
          focusBeforeSave.current = document.activeElement as HTMLElement;
          setSaveError(undefined);
          const save = async (version: number | undefined, retries: number): Promise<Id | null | undefined> => {
            let stale = false;
            const id = await apply(next, { expected: version, onError: error => {
              if (version === undefined || !error || !Object.hasOwn(t.errors, error.code)) return false;
              stale = error.code === "stale" && !!recheck && retries > 0;
              if (!stale) setSaveError(t.errors[error.code]);
              return true;
            } });
            if (!stale) return id;
            const fresh = await recheck!().catch(reportError);
            if (typeof fresh === "number") return save(fresh, retries - 1);
            setSaveError(t.errors.stale);
          };
          setChecking(true);
          const id = await save(expected, 3).finally(() => setChecking(false));
          if (id !== undefined) {
            close();
            if (id !== null) created?.(id);
          }
          return;
        }
        await saveChecked(safeSave, e.currentTarget);
      }}>
        <fieldset className="contents" disabled={busy} inert={busy}>{children}</fieldset>
        {saveError && <p role="alert" className="text-destructive">{saveError}</p>}
        {missing && <div role="alert" className="rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">
          {t.itemNoLongerExists}
        </div>}
        {conflict && <div role="alert" className="grid gap-2 rounded-lg border border-border bg-muted/60 p-3 text-sm">
          <p className="font-medium text-foreground">{t.conflictTitle}</p>
          <dl className="grid gap-1">
            {conflict.items.map(item => <div key={item.key} className="flex flex-wrap gap-x-2">
              <dt className="font-semibold">{item.label}:</dt>
              <dd className="whitespace-pre-wrap break-words">{item.value}</dd>
            </div>)}
          </dl>
          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <Button type="button" variant="outline" disabled={busy} onClick={() => {
              safeSave?.takeFresh(conflict.updates, conflict.snapshot);
              decide(conflict);
            }}>{t.takeNewVersion}</Button>
            <Button type="button" disabled={busy} onClick={() => {
              decide(conflict);
              if (safeSave && formEl.current) void saveChecked(safeSave, formEl.current);
            }}>{t.saveMine}</Button>
          </div>
        </div>}
        <footer>
          <Button variant="outline" disabled={busy} type="button" onClick={() => guard(close)}>{t.cancel}</Button>
          {!conflict && <Button disabled={busy || disabled} type="submit">{t.save}</Button>}
        </footer>
      </form>
      {confirmation}
    </DialogContent>
  </Dialog>;
}

const field = (data: FormData, key: string) => String(data.get(key) ?? "").trim();

export function NameAndFlagForm({ title, nameLabel, flagLabel, initial, fresh, save, close, children }: FormProps & {
  title: string;
  nameLabel: string;
  flagLabel: string;
  initial?: { name: string; flag: boolean };
  fresh: (snapshot: Snapshot) => { name: string; flag: boolean } | null;
  save: (name: string, flag: boolean) => Action;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(initial?.name ?? "");
  const [flag, setFlag] = useState(initial?.flag ?? false);
  return <Editor title={title} close={close} action={() => save(name.trim(), flag)} safeSave={initial && {
    initial: () => initial,
    current: () => ({ name: name.trim(), flag }),
    fresh,
    action: record => save(String(record.name), record.flag === true),
    conflict: (key, value) => key === "name" ? { label: nameLabel, value: String(value) } :
      { label: flagLabel, value: value ? t.yes : t.no },
    takeFresh: updates => {
      if ("name" in updates) setName(String(updates.name));
      if ("flag" in updates) setFlag(updates.flag === true);
    },
  }}>
    <label>{nameLabel}<Input name="name" required value={name} onChange={e => setName(e.target.value)}/></label>
    <label className="check"><Checkbox name="flag" checked={flag} onCheckedChange={checked => setFlag(checked === true)}/>{flagLabel}</label>
    {children}
  </Editor>;
}

function projectRecord(proj: Project, areaFields: Area["fields"]): Record<string, MergeValue> {
  const byId = new Map(proj.values.map(v => [v.field_id, v.value]));
  return {
    name: proj.name,
    stage_id: proj.stage_id,
    notes: proj.notes,
    waiting: proj.waiting,
    ...Object.fromEntries(areaFields.map(f => [`value:${f.id}`, byId.get(f.id) ?? ""])),
  };
}

export function ProjectForm({ project: p, areaId, stageId, ...props }: FormProps & { project?: Project; areaId: Id; stageId?: Id }) {
  const { t, dates } = useI18n();
  const { snapshot } = useApp();
  const [area, setArea] = useState(areaId);
  const [openingArea] = useState(() => snapshot.areas.find(a => a.id === areaId));
  const selected = snapshot.areas.find(a => a.id === area) ?? openingArea;
  const { stages, fields } = selected ?? { stages: [], fields: [] };
  const [name, setName] = useState(p?.name ?? "");
  const [stage, setStage] = useState(() => String(p?.stage_id ?? stageId ?? stages[0]?.id ?? ""));
  const [values, setValues] = useState<Record<Id, string>>(() => Object.fromEntries(
    p?.values.map(({ field_id, value }) => [field_id, value]) ?? []
  ));
  const [waiting, setWaiting] = useState(p?.waiting ?? "");
  const [notes, setNotes] = useState(p?.notes ?? "");
  const [initial] = useState<Record<string, MergeValue>>(() => (p ? projectRecord(p, fields) : {}));

  const safeSave: SafeSave | undefined = p ? {
    initial: () => initial,
    current: () => ({
      name: name.trim(),
      stage_id: Number(stage),
      notes: notes.trim(),
      waiting,
      ...Object.fromEntries(fields.map(f => [`value:${f.id}`, (values[f.id] ?? "").trim()])),
    }),
    fresh: fresh => {
      const fp = fresh.projects.find(item => item.id === p.id);
      if (!fp) return null;
      const fa = fresh.areas.find(item => item.id === fp.area_id);
      return projectRecord(fp, fa?.fields ?? fields);
    },
    action: (merged, fresh) => {
      const fa = fresh.areas.find(item => item.id === area);
      const areaFields = fa?.fields ?? fields;
      return {
        type: "save_project",
        id: p.id,
        area_id: area,
        stage_id: Number(merged.stage_id),
        name: String(merged.name),
        values: areaFields.flatMap(({ id }) => {
          const value = String(merged[`value:${id}`] ?? "").trim();
          return value ? [{ field_id: id, value }] : [];
        }),
        notes: String(merged.notes),
        waiting: String(merged.waiting),
      };
    },
    conflict: (key, freshValue, fresh) => {
      if (key === "stage_id") {
        const fa = fresh.areas.find(item => item.id === area);
        const stageName = fa?.stages.find(s => s.id === freshValue)?.name ?? String(freshValue ?? "");
        return { label: t.stage, value: formatFieldValue("stage", stageName, t, dates) };
      }
      if (key.startsWith("value:")) {
        const fieldId = Number(key.slice(6));
        const fa = fresh.areas.find(item => item.id === area);
        const fieldName = fa?.fields.find(f => f.id === fieldId)?.name ?? fields.find(f => f.id === fieldId)?.name ?? null;
        return { label: fieldLabel("value", fieldName, t), value: formatFieldValue("value", freshValue, t, dates) };
      }
      return { label: fieldLabel(key, null, t), value: formatFieldValue(key, freshValue, t, dates) };
    },
    takeFresh: updates => {
      if ("name" in updates) setName(String(updates.name ?? ""));
      if ("stage_id" in updates) setStage(String(updates.stage_id));
      if ("waiting" in updates) setWaiting(String(updates.waiting ?? ""));
      if ("notes" in updates) setNotes(String(updates.notes ?? ""));
      const valueUpdates = Object.entries(updates).filter(([key]) => key.startsWith("value:"));
      if (valueUpdates.length) {
        setValues(prev => {
          const next = { ...prev };
          for (const [key, val] of valueUpdates) next[Number(key.slice(6))] = String(val ?? "");
          return next;
        });
      }
    },
  } : undefined;

  return <Editor {...props} title={p ? t.editProject : t.newProject} safeSave={safeSave} action={p ? undefined : () => ({
    type: "save_project", id: null, area_id: area, stage_id: Number(stage),
    name: name.trim(), values: fields.flatMap(({ id }) => {
      const value = values[id]?.trim();
      return value ? [{ field_id: id, value }] : [];
    }),
    notes: notes.trim(), waiting,
  })}>
    <label>{t.projectName}<Input name="name" required value={name} onChange={e => setName(e.target.value)}/></label>
    <SelectField label={t.area} name="area" value={String(area)} disabled={!!p || snapshot.areas.length === 1}
      onValueChange={value => {
        const nextArea = Number(value);
        setArea(nextArea);
        const nextStages = snapshot.areas.find(a => a.id === nextArea)?.stages ?? [];
        if (nextStages.length) setStage(String(nextStages[0]!.id));
      }}
      options={snapshot.areas.map(a => ({ value: String(a.id), label: a.name }))}/>
    <input type="hidden" name="fieldDrafts" value={JSON.stringify(Object.entries(values).filter(([, value]) => value))}/>
    {!!fields.length && <div className="pair">
      {fields.map(({ id, name: fname }) => <label key={id}>{fname}<Input name={`field-${id}`} value={values[id] ?? ""}
        onChange={e => setValues({ ...values, [id]: e.target.value })}/></label>)}
    </div>}
    <SelectField label={t.stage} name="stage" value={stage} onValueChange={setStage}
      options={stages.map(s => ({ value: String(s.id), label: s.name,
        content: <StagePill stages={stages} id={s.id}/> }))}/>
    <label>{t.expectedReply}<Textarea name="waiting" value={waiting} onChange={e => setWaiting(e.target.value)}/></label>
    <label>{t.notes}<Textarea name="notes" value={notes} onChange={e => setNotes(e.target.value)}/></label>
  </Editor>;
}

function taskRecord(item: Task, projects: Project[]): Record<string, MergeValue> {
  return {
    title: item.title,
    notes: item.notes,
    priority: item.priority,
    due: item.due,
    ...Object.fromEntries(projects.map(p => {
      const link = p.tasks.find(l => l.task_id === item.id);
      return [`project:${p.id}`, link ? link.note : null];
    })),
  };
}

export function TaskForm({ projectId, task, close }: FormProps & { projectId: Id; task?: Task }) {
  const { t, dates } = useI18n();
  const { snapshot } = useApp();
  const [query, setQuery] = useState("");
  const [title, setTitle] = useState(task?.title ?? "");
  const [priority, setPriority] = useState<Priority>(task?.priority ?? "normal");
  const [due, setDue] = useState(task?.due ?? "");
  const [notes, setNotes] = useState(task?.notes ?? "");
  const [selected, setSelected] = useState<Id[]>(task?.project_ids ?? [projectId]);
  const [linkNotes, setLinkNotes] = useState<Record<Id, string>>(() => Object.fromEntries(
    snapshot.projects.map(p => [p.id, p.tasks.find(link => link.task_id === task?.id)?.note ?? ""])
  ));
  const [initial] = useState<Record<string, MergeValue>>(() => (task ? taskRecord(task, snapshot.projects) : {}));
  const visible = snapshot.projects.filter(p => [p.name, ...p.values.map(v => v.value)].some(matcher(query)));

  const safeSave: SafeSave | undefined = task ? {
    initial: () => initial,
    current: () => ({
      title: title.trim(),
      notes: notes.trim(),
      priority,
      due: due || null,
      ...Object.fromEntries(snapshot.projects.map(p => [
        `project:${p.id}`,
        selected.includes(p.id) ? (linkNotes[p.id] ?? "") : null,
      ])),
    }),
    fresh: fresh => {
      const ft = fresh.tasks.find(item => item.id === task.id);
      return ft ? taskRecord(ft, fresh.projects) : null;
    },
    action: (merged, fresh) => ({
      type: "save_task",
      id: task.id,
      title: String(merged.title),
      notes: String(merged.notes),
      priority: merged.priority as Priority,
      due: (merged.due as string | null) || null,
      projects: fresh.projects.flatMap(p => {
        const value = merged[`project:${p.id}`];
        return typeof value === "string" ? [{ project_id: p.id, note: value }] : [];
      }),
    }),
    conflict: (key, freshValue, fresh) => {
      if (key.startsWith("project:")) {
        const pid = Number(key.slice(8));
        const pname = fresh.projects.find(p => p.id === pid)?.name
          ?? snapshot.projects.find(p => p.id === pid)?.name ?? null;
        const formatted = freshValue === "" ? t.linked
          : freshValue === null ? t.unlinked
            : formatFieldValue("project", freshValue, t, dates);
        return { label: fieldLabel("project", pname, t), value: formatted };
      }
      return {
        label: key === "title" ? t.taskName : fieldLabel(key, null, t),
        value: formatFieldValue(key, freshValue, t, dates),
      };
    },
    takeFresh: updates => {
      if ("title" in updates) setTitle(String(updates.title ?? ""));
      if ("notes" in updates) setNotes(String(updates.notes ?? ""));
      if ("priority" in updates) setPriority(updates.priority as Priority);
      if ("due" in updates) setDue(String(updates.due ?? ""));
      const projectUpdates = Object.entries(updates).filter(([key]) => key.startsWith("project:"));
      if (projectUpdates.length) {
        setSelected(prev => {
          const next = new Set(prev);
          for (const [key, val] of projectUpdates) {
            const pid = Number(key.slice(8));
            if (typeof val === "string") next.add(pid);
            else next.delete(pid);
          }
          return [...next];
        });
        setLinkNotes(prev => {
          const next = { ...prev };
          for (const [key, val] of projectUpdates) next[Number(key.slice(8))] = typeof val === "string" ? val : "";
          return next;
        });
      }
    },
  } : undefined;

  return <Editor close={close} title={task ? t.editTask : t.newTask} disabled={!selected.length} safeSave={safeSave}
    action={task ? undefined : () => ({
      type: "save_task", id: null, title: title.trim(), notes: notes.trim(),
      priority, due: due || null,
      projects: selected.map(project_id => ({ project_id, note: linkNotes[project_id] ?? "" })),
    })}>
    <label>{t.taskName}<Input name="title" required value={title} onChange={e => setTitle(e.target.value)}/></label>
    <div className="pair">
      <SelectField label={t.priority} name="priority" value={priority} onValueChange={v => setPriority(v as Priority)}
        options={Object.entries(t.priorities).map(([value, label]) => ({ value, label,
          content: <span className="priority-option" data-priority={value}>{label}</span> }))}/>
      <DateField label={t.dueDate} name="due" value={due} onChange={setDue} today={snapshot.local_date}/>
    </div>
    <label>{t.notes}<Textarea name="notes" value={notes} onChange={e => setNotes(e.target.value)}/></label>
    <input type="hidden" name="linked" value={JSON.stringify([...selected].sort((a, b) => a - b))}/>
    <input type="hidden" name="linkNotes" value={JSON.stringify(linkNotes)}/>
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
              value={linkNotes[p.id] ?? ""} onChange={e => setLinkNotes({ ...linkNotes, [p.id]: e.target.value })}/>}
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

function deadlineRecord(d: Deadline): Record<string, MergeValue> {
  return {
    label: d.label,
    date: d.date,
    time: d.time,
    zone: d.zone,
    verified: d.verified,
  };
}

export function DeadlineForm({ projectId, deadline: d, close }: FormProps & { projectId: Id; deadline?: Deadline }) {
  const { t, dates } = useI18n();
  const { snapshot } = useApp();
  const id = useId();
  const storedTimeRef = useRef(d?.time ?? undefined);
  const initialTimeRef = useRef(storedTimeRef.current?.slice(0, 5) ?? "");
  const [label, setLabel] = useState(d?.label ?? "");
  const [date, setDate] = useState(d?.date ?? "");
  const [time, setTime] = useState(initialTimeRef.current);
  const [zone, setZone] = useState(d?.zone ?? "");
  const [verified, setVerified] = useState(d?.verified ?? false);
  const [submitted, setSubmitted] = useState(false);
  const [initial] = useState<Record<string, MergeValue>>(() => (d ? deadlineRecord(d) : {}));
  const dateError = !date ? t.dateRequired : undefined;
  const timeError = time.trim() && !validTime.test(time.trim()) ? t.invalidTime : undefined;
  const zoneError = zone.trim() && !zoneNames.has(zone.trim()) ? t.invalidZone : undefined;

  function resolvedTime() {
    const minutes = time.trim();
    if (!minutes) return null;
    return minutes === initialTimeRef.current && storedTimeRef.current
      ? storedTimeRef.current
      : `${minutes}:00`;
  }

  const safeSave: SafeSave | undefined = d ? {
    initial: () => initial,
    merge: mergeDeadline,
    current: () => {
      setSubmitted(true);
      if (dateError || timeError || zoneError) return null;
      return {
        label: label.trim(),
        date,
        time: resolvedTime(),
        zone: zone.trim() || null,
        verified,
      };
    },
    fresh: fresh => {
      const fd = fresh.projects.find(p => p.id === projectId)?.deadlines.find(item => item.id === d.id);
      return fd ? deadlineRecord(fd) : null;
    },
    action: merged => ({
      type: "save_deadline",
      id: d.id,
      project_id: projectId,
      label: String(merged.label),
      date: String(merged.date),
      time: (merged.time as string | null) ?? null,
      zone: (merged.zone as string | null) ?? null,
      verified: Boolean(merged.verified),
    }),
    conflict: (key, freshValue) => ({
      label: fieldLabel(key, null, t),
      value: formatFieldValue(key, freshValue, t, dates),
    }),
    takeFresh: updates => {
      if ("label" in updates) setLabel(String(updates.label ?? ""));
      if ("date" in updates) setDate(String(updates.date ?? ""));
      if ("time" in updates) {
        const nextTime = (updates.time as string | null) ?? null;
        storedTimeRef.current = nextTime ?? undefined;
        initialTimeRef.current = storedTimeRef.current?.slice(0, 5) ?? "";
        setTime(initialTimeRef.current);
      }
      if ("zone" in updates) setZone(String(updates.zone ?? ""));
      if ("verified" in updates) setVerified(Boolean(updates.verified));
    },
  } : undefined;

  return <Editor close={close} title={d ? t.editDeadline : t.addDeadline} safeSave={safeSave} action={d ? undefined : () => {
    setSubmitted(true);
    if (dateError || timeError || zoneError) return null;
    return {
      type: "save_deadline", id: null, project_id: projectId, label: label.trim(),
      date, time: resolvedTime(), zone: zone.trim() || null, verified,
    };
  }}>
    <label>{t.title}<Input name="label" required value={label} onChange={e => setLabel(e.target.value)}/></label>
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
      <datalist id={id + "-zones"}>{zones.map(z => <option value={z} key={z}/>)}</datalist>
      {submitted && zoneError && <small id={id + "-zone"} role="alert" className="text-destructive">{zoneError}</small>}
    </div>
    <label className="check"><Checkbox name="verified" checked={verified} onCheckedChange={v => setVerified(v === true)}/>{t.dateVerified}</label>
  </Editor>;
}

export function LinkForm({ projectId, link, close }: FormProps & { projectId: Id; link?: Link }) {
  const { t, dates } = useI18n();
  const [title, setTitle] = useState(link?.title ?? "");
  const [url, setUrl] = useState(link?.url ?? "");
  const [initial] = useState<Record<string, MergeValue>>(() => ({ title: link?.title ?? "", url: link?.url ?? "" }));

  const safeSave: SafeSave | undefined = link ? {
    initial: () => initial,
    current: () => ({ title: title.trim(), url: url.trim() }),
    fresh: fresh => {
      const fl = fresh.projects.find(p => p.id === projectId)?.links.find(item => item.id === link.id);
      return fl ? { title: fl.title, url: fl.url } : null;
    },
    action: merged => ({
      type: "save_link",
      project_id: projectId,
      id: link.id,
      title: String(merged.title),
      url: String(merged.url),
    }),
    conflict: (key, freshValue) => ({
      label: fieldLabel(key, null, t),
      value: formatFieldValue(key, freshValue, t, dates),
    }),
    takeFresh: updates => {
      if ("title" in updates) setTitle(String(updates.title ?? ""));
      if ("url" in updates) setUrl(String(updates.url ?? ""));
    },
  } : undefined;

  return <Editor close={close} title={link ? t.editLink : t.addLink} safeSave={safeSave} action={link ? undefined : data => ({
    type: "save_link", project_id: projectId, id: null, title: field(data, "title"), url: field(data, "url"),
  })}>
    <label>{t.title}<Input name="title" value={title} onChange={e => setTitle(e.target.value)} required/></label>
    <label>{t.address}<Input name="url" type="url" placeholder="https://" value={url} onChange={e => setUrl(e.target.value)} required/></label>
  </Editor>;
}
