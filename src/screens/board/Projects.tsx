import { useI18n } from "@/lib/i18n";
import { useRef, type ReactNode } from "react";
import { ChevronDown, X } from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Checkbox } from "@/components/ui/checkbox";
import { Status, statuses } from "@/components/common";
import type { Area, Health, Id } from "@/lib/model";
import { useSettings, views } from "@/lib/settings";
import { useApp } from "@/lib/state";
import { Calendar } from "./Calendar";
import { Columns } from "./Columns";
import { ProjectList } from "./ProjectList";
import { Timeline } from "./Timeline";
import "./board.css";

function AreaPicker({ area, choose }: { area?: Area; choose: (area: Id | "all") => void }) {
  const { t } = useI18n();
  const { snapshot: { areas, projects } } = useApp();
  return <DropdownMenu>
    <DropdownMenuTrigger className="area-picker" title={area?.name}>
      <span className="truncate">{area?.name ?? t.allAreas}</span><ChevronDown size={18}/>
    </DropdownMenuTrigger>
    <DropdownMenuContent className="area-options">
      <DropdownMenuRadioGroup aria-label={t.areas} value={String(area?.id ?? "all")}
        onValueChange={value => choose(value === "all" ? "all" : Number(value))}>
        {areas.map(a => <DropdownMenuRadioItem key={a.id} value={String(a.id)}>
          <span className="truncate" title={a.name}>{a.name}</span><small>{projects.filter(p => p.area_id === a.id).length}</small>
        </DropdownMenuRadioItem>)}
        {areas.length > 1 && <>
          <DropdownMenuSeparator/>
          <DropdownMenuRadioItem value="all"><span>{t.allAreas}</span><small>{projects.length}</small></DropdownMenuRadioItem>
        </>}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>;
}

export function Projects({ health, setHealth, area, chooseArea, add, open, selected, create }: {
  health: Health | null; setHealth: (health: Health | null) => void;
  area?: Area; chooseArea: (area: Id | "all") => void; add: ReactNode; open: (id: Id, preview?: boolean) => void; selected?: Id;
  create: (areaId: Id, stageId: Id) => void;
}) {
  const { t } = useI18n();
  const { snapshot } = useApp();
  const showAllButton = useRef<HTMLButtonElement>(null);
  const { settings: { view, hideDone }, update } = useSettings();
  const areas = area ? [area] : snapshot.areas;
  const all = snapshot.projects.filter(p => !area || p.area_id === area.id);
  const projects = all.filter(p => !hideDone || p.health !== "done");
  const visible = projects.filter(p => !health || p.health === health);
  const ids = new Set(visible.map(p => p.id));
  return <>
    <header className="page-header">
      <h1 className="min-w-0"><AreaPicker area={area} choose={chooseArea}/></h1>
      <div className="segments" role="group" aria-label={t.view}>
        {views.map(key => <button key={key} aria-pressed={view === key} onClick={() => update({ view: key })}>{t.views[key]}</button>)}
      </div>
      {add}
    </header>
    <div className="filters" role="group" aria-label={t.filterByHealth}>
      <button ref={showAllButton} aria-pressed={!health} onClick={() => setHealth(null)}>{t.all} <b>{projects.length}</b></button>
      {(Object.keys(statuses) as Health[]).map(key => <button key={key} aria-pressed={health === key}
        onClick={() => setHealth(key === health ? null : key)}>
        <Status health={key}/>{" "}<b>{projects.filter(p => p.health === key).length}</b>
      </button>)}
      {health && <button className="clear-filter" onClick={() => {
        // This button disappears, so keep keyboard users in the filter bar.
        showAllButton.current?.focus();
        setHealth(null);
      }}><X size={14}/>{t.clearFilter}</button>}
      <label className="ml-auto flex items-center gap-2">
        <Checkbox checked={hideDone} onCheckedChange={checked => update({ hideDone: checked === true })}/>{t.hideDone}
      </label>
    </div>
    {!visible.length && <p>{all.length ? t.noFilteredProjects : area ? t.emptyArea : t.addFirstProject}</p>}
    {view === "list" && <ProjectList areas={areas} projects={visible} open={open} selected={selected}/>}
    {view === "board" && areas.map(a => <Columns key={a.id} titled={!area} area={a} visible={ids}
      projects={snapshot.projects.filter(p => p.area_id === a.id)} open={open} create={stageId => create(a.id, stageId)}/>)}
    {view === "timeline" && <Timeline projects={visible} open={open}/>}
    {view === "calendar" && <Calendar panelOpen={selected !== undefined} projects={visible} open={open}/>}
  </>;
}
