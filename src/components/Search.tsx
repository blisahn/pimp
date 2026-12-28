import { useI18n } from "@/lib/i18n";
import { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { useApp, useRefreshHold } from "@/lib/state";
import { matcher } from "@/lib/text";
import type { Id } from "@/lib/model";

export const pageIds = ["today", "projects", "documents", "assistants", "chat"] as const;
export type Page = typeof pageIds[number];

export function Search({ navigate, open, close }: {
  navigate: (page: Page) => void; open: (id: Id) => void; close: () => void;
}) {
  const { t } = useI18n();
  const { snapshot } = useApp();
  useRefreshHold(true);
  const [query, setQuery] = useState("");
  const [index, select] = useState(0);
  const matches = matcher(query);
  const previous = useRef(document.activeElement as HTMLElement | null);
  const destination = useRef<"page" | "panel" | undefined>(undefined);
  const projects = new Map(snapshot.projects.map(p => [p.id, p]));
  function show(id: Id) {
    destination.current = "panel";
    open(id);
  }
  const results = [
    ...pageIds.filter(id => (snapshot.areas.length || id === "chat") && matches(t.pages[id])).map(id => ({
      name: t.pages[id], hint: t.page, run: () => { destination.current = "page"; navigate(id); },
    })),
    ...snapshot.projects.filter(p => matches(p.name) || p.values.some(v => matches(v.value))).map(p => ({
      name: p.name, hint: p.values.map(v => v.value).join(" · "), run: () => show(p.id),
    })),
    ...snapshot.tasks.filter(t => matches(t.title))
      .sort((a, b) => Number(!!a.done_at) - Number(!!b.done_at))
      .flatMap(task => {
        const linked = task.project_ids.map(id => projects.get(id)).filter(p => !!p);
        const target = linked.find(p => p.health !== "done") ?? linked[0];
        return target ? [{ name: task.title, hint: t.taskSearchHint(linked.map(p => p.name).join(", ")), run: () => show(target.id) }] : [];
      }),
  ];
  useEffect(() => {
    document.getElementById("hit-" + index)?.scrollIntoView({ block: "nearest" });
  }, [index, query]);

  return <Dialog open onOpenChange={value => { if (!value) close(); }}>
    <DialogContent aria-describedby={undefined} className="palette" onCloseAutoFocus={event => {
      event.preventDefault();
      if (destination.current === "panel") return;
      if (!destination.current) return previous.current?.focus();
      const heading = document.querySelector<HTMLElement>("main:not([hidden]) .page:not([hidden]) h1, .chat-page h1");
      if (heading) {
        heading.tabIndex = -1;
        heading.focus();
      }
    }}>
      <DialogTitle>{t.searchTitle}</DialogTitle>
      <Input role="combobox" aria-label={t.search} aria-controls="hits" aria-expanded
        aria-activedescendant={results.length ? "hit-" + index : undefined}
        value={query} onChange={e => { setQuery(e.target.value); select(0); }}
        onKeyDown={e => {
          if (!results.length || e.nativeEvent.isComposing) return;
          if (e.key === "Enter") results[index]?.run();
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            select((index + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length);
          }
        }}/>
      <div role="listbox" aria-label={t.searchResults} id="hits">
        {results.map((result, i) => <button key={i} id={"hit-" + i} role="option" tabIndex={-1}
          aria-selected={index === i} onClick={result.run}>
          <strong className="truncate">{result.name}</strong><small className="truncate">{result.hint}</small>
        </button>)}
      </div>
      {!results.length && <p>{t.noResults}</p>}
    </DialogContent>
  </Dialog>;
}
