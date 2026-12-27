import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { useApp, useRefreshHold } from "@/lib/state";
import { matcher } from "@/lib/text";
import type { Id } from "@/lib/model";

export const pages = { today: "Bugün", projects: "Projeler", documents: "Ortak belgeler" };
export type Page = keyof typeof pages;
export const pageIds = Object.keys(pages) as Page[];

export function Search({ navigate, open, close }: {
  navigate: (page: Page) => void; open: (id: Id) => void; close: () => void;
}) {
  const { snapshot } = useApp();
  useRefreshHold(true);
  const [query, setQuery] = useState("");
  const [index, select] = useState(0);
  const matches = matcher(query);
  const results = [
    ...pageIds.filter(id => matches(pages[id])).map(id => ({
      name: pages[id], hint: "Sayfa", run: () => navigate(id),
    })),
    ...snapshot.projects.filter(p => matches(p.name) || p.values.some(v => matches(v.value))).map(p => ({
      name: p.name, hint: p.values.map(v => v.value).join(" · "), run: () => open(p.id),
    })),
  ];
  useEffect(() => {
    document.getElementById("hit-" + index)?.scrollIntoView({ block: "nearest" });
  }, [index, query]);

  return <Dialog open onOpenChange={value => { if (!value) close(); }}>
    <DialogContent aria-describedby={undefined} className="palette">
      <DialogTitle>Proje veya sayfa ara</DialogTitle>
      <Input role="combobox" aria-label="Ara" aria-controls="hits" aria-expanded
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
      <div role="listbox" aria-label="Sonuçlar" id="hits">
        {results.map((result, i) => <button key={i} id={"hit-" + i} role="option" tabIndex={-1}
          aria-selected={index === i} onClick={result.run}>
          <strong className="truncate">{result.name}</strong><small className="truncate">{result.hint}</small>
        </button>)}
      </div>
      {!results.length && <p>Sonuç bulunamadı.</p>}
    </DialogContent>
  </Dialog>;
}
