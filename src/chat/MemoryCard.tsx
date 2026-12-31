import { useRef, useState } from "react";
import { MemoryEditor } from "@/components/MemoryList";
import { Button } from "@/components/ui/button";
import type { MemoryProposal, ProposalAction } from "@/lib/chat";
import type { ApiError } from "@/lib/model";
import { useI18n } from "@/lib/i18n";
import { useApp } from "@/lib/state";
import type { Options } from "./options";
import { useWords } from "./words";

export function MemoryCard({ conversation, proposal, update, options }: {
  conversation: string; proposal: MemoryProposal; update: (proposal: MemoryProposal) => void; options: Options;
}) {
  const { client, snapshot, restoring } = useApp();
  const { t, dates } = useI18n();
  const w = useWords();
  const [editing, edit] = useState(false);
  const [error, report] = useState<string>();
  const status = useRef<HTMLDivElement>(null);
  const { outcome, fields, before, issue, saved } = proposal;
  const changed = issue === "changed";
  const blocked = options.running || options.undoing || restoring || issue === "restored";
  const conflict = w("Önceki kayıt değişti. Yeni bir kayıt olarak ekleyebilirsin.",
    "The previous entry changed. You can add this as a new entry.");
  const scopes = [{ value: "general", label: t.general },
    ...snapshot.projects.map(p => ({ value: String(p.id), label: p.name }))];
  const project = (saved ?? fields).project_id;
  const scope = project === null ? t.general :
    snapshot.projects.find(p => p.id === project)?.name ?? proposal.project_name;

  async function act(action: ProposalAction) {
    const release = options.beginUndo();
    if (!release) return t.operationFailed;
    report(undefined);
    try {
      const next = await client.chatProposal(conversation, proposal.id, action);
      update(next);
      if (next.outcome !== outcome) requestAnimationFrame(() => status.current?.focus({ preventScroll: true }));
      if (next.issue === "full") return t.errors.memory_list_full;
      if (next.issue === "changed") return conflict;
    } catch (e) {
      const code = (e as ApiError | null)?.code;
      const message = code && Object.hasOwn(t.errors, code) ? t.errors[code] : t.operationFailed;
      report(message);
      return message;
    } finally {
      release();
    }
  }

  return <div className="my-1 min-w-0 text-sm [overflow-wrap:anywhere]" ref={status} tabIndex={-1}>
    <div role="status" className="text-muted-foreground">
      {outcome === "skipped" && w("Öneri atlandı.", "Proposal skipped.")}
      {outcome === "undone" && w("Hafıza kaydı geri alındı.", "Memory change undone.")}
      {outcome === "saved" && <>{w("Hafızaya kaydedildi", "Saved to memory")} · {scope} · <span className="whitespace-pre-wrap">{saved?.text}</span>
        {!changed && <Button variant="link" size="sm" disabled={blocked} onClick={() => void act({ type: "undo" })}>{t.undo}</Button>}</>}
    </div>
    {outcome === "open" && <section aria-label={w("Hafıza önerisi", "Memory proposal")}
      className="grid min-w-0 grid-cols-1 gap-2 rounded-xl border p-3">
      <div className="text-muted-foreground">
        {t.settingsSections.memory} · {scope} · {t.memory[fields.kind]}
        {fields.decided_on && <> · <time dateTime={fields.decided_on}>{dates.date(fields.decided_on)}</time></>}
      </div>
      {before && <p className="whitespace-pre-wrap text-muted-foreground">{w("Önceki", "Previous")} · {before.text}</p>}
      <p className="whitespace-pre-wrap">{before && w("Yeni · ", "New · ")}{fields.text}</p>
      {fields.reason && <p className="whitespace-pre-wrap text-muted-foreground">{fields.reason}</p>}
      {changed && <p role="alert">{conflict}</p>}
      {issue === "full" && <p role="alert">{t.errors.memory_list_full}
        <Button size="sm" variant="link" onClick={() => { options.setSection("memory"); options.setDialog(true); }}>
          {w("Hafızayı aç", "Open memory")}
        </Button>
      </p>}
      <div className="flex flex-wrap gap-1">
        <Button size="sm" disabled={blocked} onClick={() => void act({ type: "save", as_new: changed })}>
          {changed ? w("Yeni kayıt ekle", "Save as new") : t.save}
        </Button>
        <Button size="sm" variant="outline" disabled={blocked} onClick={() => edit(true)}>{w("Düzenle", "Edit")}</Button>
        <Button size="sm" variant="ghost" disabled={blocked} onClick={() => void act({ type: "skip" })}>{w("Atla", "Skip")}</Button>
      </div>
      {editing && <MemoryEditor scopes={scopes} draft={{ project: fields.project_id, expected: snapshot.data_version }}
        close={() => edit(false)} proposal={{ fields, save: fields => act({ type: "save", fields, as_new: changed }) }}/>}
    </section>}
    {changed && outcome === "saved" && <p role="alert">{t.errors.changed_since}</p>}
    {issue === "restored" && <p role="alert">{w("Yedek yüklendiği için bu öneri kullanılamıyor.",
      "This proposal is unavailable after a restore.")}</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </div>;
}
