import { useI18n } from "@/lib/i18n";
import { ChatActivity, useChatUndo } from "@/chat/options";
import { useWords } from "@/chat/words";
import { useContext, useCallback, useEffect, useRef, useState } from "react";
import { Bot, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  fieldLabel, formatFieldValue, localDay, targetProjectId, visibleFields,
} from "@/lib/history";
import type { Change, Id } from "@/lib/model";
import { useApp } from "@/lib/state";
import { shift } from "../board/events";
import "./assistants.css";

const PAGE_SIZE = 50;

function isLongText(text: string): boolean {
  return text.length > 160 || text.split("\n").length > 3;
}

function ExpandableText({ text, className }: { text: string; className?: string }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const long = isLongText(text);
  if (!long) return <span className={`whitespace-pre-wrap ${className ?? ""}`}>{text}</span>;
  return <span className="history-text-block">
    <span className={`${expanded ? "" : "line-clamp-3 "}whitespace-pre-wrap ${className ?? ""}`}>{text}</span>
    <button type="button" className="history-expand" aria-expanded={expanded} onClick={() => setExpanded(v => !v)}>
      {expanded ? t.showLess : t.showFullText}
    </button>
  </span>;
}

export function ChangeRow({ change, open, undoing, onUndo, ambiguous, compact = false }: {
  ambiguous?: boolean;
  compact?: boolean;
  change: Change;
  open: (id: Id) => void;
  undoing: boolean;
  onUndo: (change: Change) => void;
}) {
  const { t, dates } = useI18n();
  const { snapshot, loading } = useApp();
  const activity = useContext(ChatActivity);
  const running = activity?.running;
  const w = useWords();
  const [expanded, setExpanded] = useState(false);
  const projectId = targetProjectId(change, snapshot);
  const fields = visibleFields(change);

  const titleNode = projectId !== undefined
    ? <button type="button" className="history-title-link" onClick={() => open(projectId)}>{change.title}</button>
    : <strong>{change.title}</strong>;

  return <li className="panel history-entry" data-undone={change.undone ? "true" : undefined}>
    <div className="history-header" data-compact={compact || undefined}>
      {compact ? <button className="flex min-w-0 flex-1 items-center gap-1 text-left text-sm"
        aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        <ChevronRight size={14} className={expanded ? "shrink-0 rotate-90" : "shrink-0"}/>
        <span className={expanded ? "min-w-0 [overflow-wrap:anywhere]" : "min-w-0 truncate"}>{t.assistantSentence(change.agent, change.item, change.created, <strong>{change.title}</strong>)}
          {(expanded || ambiguous) && !!change.projects.length && <span className="block text-xs text-muted-foreground">{change.projects.join(" · ")}</span>}
        </span>
      </button> : <div className="history-summary">
        <div className="history-meta">
          <time dateTime={change.at}>{dates.time(change.at)}</time>
        </div>
        <div className="history-sentence">
          {t.assistantSentence(change.agent, change.item, change.created, titleNode)}
        </div>
        {!!change.projects.length && <div className="history-projects">{change.projects.join(" · ")}</div>}
      </div>}
      <div className="history-action">
        {change.undone ? (
          <span className="history-status undone">{t.undone}</span>
        ) : !change.can_undo ? (
          <span className="history-status">{t.changedSinceNote}</span>
        ) : (
          <Button variant="outline" size="sm" disabled={loading || undoing || running || activity?.undoing} className="disabled:pointer-events-auto"
            title={running ? w("Yanıtın bitmesini bekle", "Wait for the reply to finish") : undefined} onClick={() => onUndo(change)}>
            {t.undo}
          </Button>
        )}
      </div>
    </div>
    {compact && expanded && projectId !== undefined && <div>{titleNode}</div>}
    {(!compact || expanded) && !!fields.length && <dl className="history-fields">
      {fields.map((fc, index) => {
        const label = change.item === "area" && fc.field === "name" ? t.areaName : fieldLabel(fc.field, fc.name, t);
        if (change.created) {
          const text = formatFieldValue(fc.field, fc.new, t, dates);
          return <div key={`${fc.field}-${fc.name ?? index}`} className="history-field">
            <dt>{label}</dt>
            <dd><ExpandableText text={text}/></dd>
          </div>;
        }
        if (fc.field === "project" && fc.old === null && fc.new === "") {
          return <div key={`${fc.field}-${fc.name ?? index}`} className="history-field">
            <dt>{label}</dt>
            <dd>{t.linked}</dd>
          </div>;
        }
        if (fc.field === "project" && fc.old === "" && fc.new === null) {
          return <div key={`${fc.field}-${fc.name ?? index}`} className="history-field">
            <dt>{label}</dt>
            <dd>{t.unlinked}</dd>
          </div>;
        }
        const oldText = formatFieldValue(fc.field, fc.old, t, dates);
        const newText = formatFieldValue(fc.field, fc.new, t, dates);
        return <div key={`${fc.field}-${fc.name ?? index}`} className="history-field">
          <dt>{label}</dt>
          <dd className="history-diff">
            <ExpandableText text={oldText} className="history-old"/>
            <span className="history-arrow" aria-hidden="true">→</span>
            <span className="sr-only"> {t.changedTo} </span>
            <ExpandableText text={newText}/>
          </dd>
        </div>;
      })}
    </dl>}
  </li>;
}

export function Assistants({ open, active }: { open: (id: Id) => void; active: boolean }) {
  const { t, dates } = useI18n();
  const { snapshot, history, historyRevision, writeRevision, apply } = useApp();
  const [entries, setEntries] = useState<Change[]>();
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [undoingId, setUndoingId] = useState<Id | null>(null);
  const requestId = useRef(0);
  const shown = useRef(PAGE_SIZE);

  const loadHistory = useCallback(async () => {
    const id = ++requestId.current;
    try {
      const limit = shown.current;
      const page = await history(limit, null);
      if (requestId.current !== id) return;
      setEntries(page);
      setHasMore(page.length === limit);
      setFailed(false);
    } catch {
      if (requestId.current !== id) return;
      setFailed(true);
    }
  }, [history]);

  useEffect(() => {
    if (active) void loadHistory();
  }, [active, historyRevision, writeRevision, loadHistory]);

  async function loadMore() {
    if (!entries || loadingMore) return;
    setLoadingMore(true);
    shown.current += PAGE_SIZE;
    try {
      await loadHistory();
    } finally {
      setLoadingMore(false);
    }
  }

  const { run: runUndo } = useChatUndo();
  const handleUndo = (change: Change) => runUndo(async signal => {
    const { id, created } = change;
    setUndoingId(id);
    let changedSince = false;
    try {
      const res = await apply({ type: "undo_change", id }, {
        undoingCreation: created,
        onError: error => { changedSince = error?.code === "changed_since"; },
      });
      if (!signal.aborted && (res !== undefined || changedSince)) await loadHistory();
    } finally {
      setUndoingId(null);
    }
  });

  const today = snapshot.local_date;
  const yesterday = shift(today, -1);
  const groups: { day: string; label: string; items: Change[] }[] = [];
  for (const entry of entries ?? []) {
    const day = localDay(entry.at);
    const current = groups[groups.length - 1];
    if (current && current.day === day) {
      current.items.push(entry);
    } else {
      const label = day === today ? t.today : day === yesterday ? t.yesterday : dates.date(day);
      groups.push({ day, label, items: [entry] });
    }
  }

  return <section className="assistants">
    <header className="page-header">
      <h1>{t.pages.assistants}</h1>
    </header>
    {!entries && !failed && <p role="status">{t.loading}</p>}
    {failed && !entries && <div className="centered">
      <p role="alert">{t.historyLoadFailed}</p>
      <Button onClick={() => void loadHistory()}>{t.retry}</Button>
    </div>}
    {entries && !entries.length && <div className="centered">
      <Bot size={42} className="text-primary"/>
      <h2>{t.noAssistantChanges}</h2>
      <p>{t.assistantsEmptyHelp}</p>
    </div>}
    {groups.map(group => <section key={group.day} className="history-day" aria-label={group.label}>
      <h2>{group.label}</h2>
      <ul className="history-list">
        {group.items.map(change => <ChangeRow key={change.id} change={change} open={open}
          undoing={undoingId !== null} onUndo={handleUndo}/>)}
      </ul>
    </section>)}
    {hasMore && <div className="flex justify-center pt-2">
      <Button variant="outline" disabled={loadingMore} onClick={() => void loadMore()}>{t.showMore}</Button>
    </div>}
  </section>;
}
