import { Brain, Pencil, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { useI18n } from "@/lib/i18n";
import type { Id, Memory, MemoryFields } from "@/lib/model";
import { useSettings } from "@/lib/settings";
import { reportError, useApp } from "@/lib/state";
import { DateField } from "./forms/DateField";
import { Editor } from "./forms/Forms";
import { SelectField } from "./forms/SelectField";
import { Remove } from "./Remove";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";

// Match Rust's str::trim and chars(), including whitespace outside JS trim's set.
function lengthOf(text: string, reason: string | null) {
  const count = (value: string) => Array.from(value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "")).length;
  return count(text) + count(reason ?? "");
}

interface Draft {
  entry?: Memory;
  project: Id | null;
  expected: number;
}

type Scope = { value: string; label: string };

export function MemoryEditor({ draft, scopes, close, proposal }: {
  draft: Draft; scopes: Scope[]; close: () => void;
  proposal?: { fields: MemoryFields; save: (fields: MemoryFields) => Promise<string | undefined> };
}) {
  const { t } = useI18n();
  const { client, snapshot } = useApp();
  const { entry } = draft;
  const initial = proposal?.fields ?? entry;
  const [text, setText] = useState(initial?.text ?? "");
  const [kind, setKind] = useState<string>(initial?.kind ?? "note");
  const [scope, setScope] = useState(String(draft.project ?? "general"));
  const [date, setDate] = useState(initial?.decided_on ?? snapshot.local_date);
  const [reason, setReason] = useState(initial?.reason ?? "");
  const decision = kind === "decision";
  const count = lengthOf(text, decision ? reason : null);
  const fields: MemoryFields = {
    project_id: scope === "general" ? null : Number(scope),
    text, kind: decision ? "decision" : "note", decided_on: decision ? date : null, reason: decision ? reason : null,
  };
  return <Editor submit={proposal && (() => proposal.save(fields))} title={entry || proposal ? t.memory.edit : t.memory.add} close={close} expected={draft.expected}
    recheck={async () => {
      const version = await client.dataVersion();
      const fresh = entry && (await client.memories()).find(e => e.id === entry.id);
      const same = !entry || (fresh && (Object.keys(entry) as (keyof Memory)[]).every(key => fresh[key] === entry[key]));
      return same ? version : undefined;
    }}
    disabled={!lengthOf(text, null) || (decision && !date)}
    action={() => ({ type: "save_memory", id: entry?.id ?? null, ...fields })}>
    <label>{t.memory.text}<Textarea className="max-h-36" name="text" required value={text} onChange={e => setText(e.target.value)}/></label>
    <div className="grid grid-cols-2 gap-3">
      <SelectField name="kind" label={t.memory.kind} value={kind} onValueChange={setKind}
        options={[{ value: "note", label: t.memory.note }, { value: "decision", label: t.memory.decision }]}/>
      <SelectField name="scope" label={t.memory.scope} options={scopes} value={scope} onValueChange={setScope}/>
    </div>
    {decision && <>
      <DateField name="date" label={t.date} today={snapshot.local_date} value={date} onChange={setDate} required/>
      <label>{t.memory.reason}<Textarea className="max-h-28" name="reason" value={reason} onChange={e => setReason(e.target.value)}/></label>
    </>}
    <output aria-label={t.memory.characters} className={count > 500 ? "text-destructive" : "text-muted-foreground"}>{count} / 500</output>
  </Editor>;
}

function MemoryRow({ entry, edit, expected, panel }: { entry: Memory; edit: () => void; expected: number; panel: boolean }) {
  const { t, dates } = useI18n();
  const { apply, loading } = useApp();
  const { id, text, enabled, decided_on, reason } = entry;
  const [error, setError] = useState<string>();
  const chars = Array.from(text);
  const name = chars.length > 48 ? chars.slice(0, 48).join("") + "…" : text;
  return <li className="flex items-start gap-2 border-t py-3">
    <div className={`min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere] ${enabled ? "" : "text-muted-foreground"}`}>
      {decided_on && <div className="mb-1 text-xs"><strong>{t.memory.decision}</strong> · <time dateTime={decided_on}>{dates.date(decided_on)}</time></div>}
      <div>{text}</div>
      {reason && <div className="mt-1 text-sm text-muted-foreground">{reason}</div>}
      {error && <div role="alert" className="mt-1 text-destructive">{error}</div>}
    </div>
    <div className="flex items-center">
      <button type="button" role="switch" aria-checked={enabled} aria-label={text} disabled={loading}
        className="mr-1 w-9 rounded-full bg-muted-foreground p-1 aria-checked:bg-primary"
        onClick={() => {
          setError(undefined);
          void apply({ type: "set_memory_enabled", id, enabled: !enabled }, { expected, onError: error => {
            if (error?.code !== "memory_list_full" && error?.code !== "memory_too_long") return false;
            setError(t.errors[error.code]);
            return true;
          } });
        }}>
        <span className={`block size-3 rounded-full bg-background ${enabled ? "ml-auto" : ""}`}/>
      </button>
      <Button variant="ghost" size="icon" aria-label={t.editRecord(name)} onClick={edit}><Pencil/></Button>
      <Remove toasterId={panel ? undefined : "settings"} name={name} description={t.memory.remove} action={{ type: "delete_memory", id }} expected={expected}/>
    </div>
  </li>;
}

export function MemoryList({ projectId }: { projectId?: Id }) {
  const { client, snapshot } = useApp();
  const { t } = useI18n();
  const { settings: { language } } = useSettings();
  const [draft, setDraft] = useState<Draft>();
  const [filter, setFilter] = useState("all");
  const [skips, setSkips] = useState(0);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ entries: Memory[]; expected: number } | null>();

  useEffect(() => {
    let current = true;
    if (projectId === undefined) client.memorySkipCount().then(count => {
      if (current) setSkips(count);
    }, reportError);
    client.memories().then(entries => {
      if (current) setResult({ entries, expected: snapshot.data_version });
    }, () => { if (current) setResult(null); });
    return () => { current = false; };
  }, [client, snapshot, retry, projectId]);

  const groups = new Map<string, Memory[]>();
  for (const entry of result?.entries ?? []) {
    const key = String(entry.project_id ?? "general");
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  const scopes = [
    { value: "general", label: t.general },
    ...snapshot.projects.map(p => ({ value: String(p.id), label: p.name }))
      .sort((a, b) => a.label.localeCompare(b.label, language)),
  ];
  const panel = projectId !== undefined;
  const available = scopes.filter(s => s.value === "general" || groups.has(s.value));
  const selected = panel ? String(projectId) : available.some(s => s.value === filter) ? filter : "all";
  const visible = available.filter(s => selected === "all" || selected === s.value);
  const number = new Intl.NumberFormat(language);
  const add = <Button variant="outline" aria-label={t.memory.add} onClick={() => setDraft({
    project: selected === "all" || selected === "general" ? null : Number(selected), expected: snapshot.data_version,
  })}><Plus/>{t.add}</Button>;

  const content = <>
    {result === undefined ? <div role="status">{t.loading}</div> : result === null ?
      <div role="alert">{t.refreshFailed} <Button onClick={() => setRetry(n => n + 1)}>{t.retry}</Button></div> :
      visible.map(({ value, label }) => {
        const entries = groups.get(value) ?? [];
        if (!entries.length && (panel || selected === "all")) return null;
        const used = entries.reduce((sum, e) => sum + (e.enabled ? lengthOf(e.text, e.reason) : 0), 0);
        return <div key={value} className="min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2 py-2">
            {!panel && <h3 className="font-semibold [overflow-wrap:anywhere]">{label}</h3>}
            <span className="text-sm tabular-nums text-muted-foreground">{number.format(used)} / {number.format(4000)}</span>
          </div>
          <ul aria-label={label}>{entries.map(entry =>
            <MemoryRow panel={panel} key={entry.id} entry={entry} expected={result.expected}
              edit={() => setDraft({ entry, project: entry.project_id, expected: result.expected })}/>)}</ul>
        </div>;
      })}
    {!panel && result && !visible.some(s => groups.has(s.value)) && <p className="text-muted-foreground">{t.memory.empty}</p>}
    {draft && <MemoryEditor draft={draft} scopes={scopes} close={() => setDraft(undefined)}/>}
  </>;
  return panel ? <section className="panel">
    <header><h2><Brain/>{t.settingsSections.memory}</h2>{add}</header>
    {content}
  </section> : <>
    <p>{t.memory.help}</p>
    {skips > 0 && <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
      {t.memory.skipped(skips)}
      <Button size="sm" variant="outline" onClick={() => void client.clearMemorySkips().then(() => {
        setSkips(0);
        setRetry(n => n + 1);
      }, reportError)}>{t.memory.clear}</Button>
    </div>}
    <div className="flex items-end justify-between gap-3">
      <SelectField label={t.memory.filter} value={selected} onValueChange={setFilter}
        options={[{ value: "all", label: t.all }, ...available]}/>
      {add}
    </div>
    {content}
  </>;
}
