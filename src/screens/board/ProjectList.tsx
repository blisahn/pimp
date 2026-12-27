import { useI18n } from "@/lib/i18n";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Countdown, Markers, ColorLabel, Progress, StagePill, statuses } from "@/components/common";
import type { Area, Id, Project } from "@/lib/model";
import { coloredField, projectFieldValues } from "@/lib/fields";
import { useApp, useRefreshHold } from "@/lib/state";

export function StageMenu({ project: p }: { project: Project }) {
  const { t } = useI18n();
  const { snapshot, apply, loading } = useApp();
  const [open, setOpen] = useState(false);
  useRefreshHold(open);
  const { stages } = snapshot.areas.find(area => area.id === p.area_id)!;
  const current = stages.find(stage => stage.id === p.stage_id);
  return <DropdownMenu open={open} onOpenChange={setOpen}>
    <DropdownMenuTrigger className="stage-trigger" disabled={loading}
      aria-label={t.projectStage(p.name, current?.name)}>
      <StagePill stages={stages} id={p.stage_id}/><ChevronDown size={13}/>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" className="w-max max-w-xs">
      <DropdownMenuRadioGroup value={String(p.stage_id)} onValueChange={value => {
        if (Number(value) !== p.stage_id) void apply({
          type: "move_project", id: p.id, stage_id: Number(value), index: 0,
        });
      }}>
        {stages.map(stage => <DropdownMenuRadioItem key={stage.id} value={String(stage.id)}>
          <StagePill stages={stages} id={stage.id}/>
        </DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>;
}

export function ProjectList({ areas, projects, open, selected }: {
  areas: Area[]; projects: Project[]; open: (id: Id, preview?: boolean) => void; selected?: Id;
}) {
  const { t } = useI18n();
  return <div role="list" aria-label={t.projects} className="project-list" onKeyDown={event => {
    if (event.defaultPrevented || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
    if (!event.currentTarget.contains(event.target as Node)) return;
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(".project-name"));
    const index = rows.findIndex(row => row.parentElement?.contains(event.target as Node));
    if (index < 0) return;
    event.preventDefault();
    const next = rows[index + (event.key === "ArrowDown" ? 1 : -1)];
    if (!next) return;
    next.focus();
    if (selected !== undefined) open(Number(next.dataset.id), true);
  }}>
    {areas.map(area => {
      const group = projects.filter(p => p.area_id === area.id);
      if (!group.length) return null;
      return <section key={area.id}>
        {areas.length > 1 && <h2>{area.name}</h2>}
        {area.stages.map(stage => {
          const rows = group.filter(p => p.stage_id === stage.id);
          if (!rows.length) return null;
          return <section key={stage.id}>
            <h3><StagePill stages={area.stages} id={stage.id}/>{rows.length}</h3>
            {rows.map(p => <ProjectRow key={p.id} project={p} area={area} open={open} selected={selected === p.id}/>)}
          </section>;
        })}
      </section>;
    })}
  </div>;
}


function ProjectRow({ project: p, area, open, selected }: {
  project: Project; area: Area; open: (id: Id) => void; selected: boolean;
}) {
  const { t } = useI18n();
  const { snapshot } = useApp();
  const label = coloredField(area);
  const { subtitle, colorLabel } = projectFieldValues(area, p);
  const next = p.health !== "done" ? snapshot.tasks.find(t => t.id === p.next_task) : undefined;
  const markersId = "markers-" + p.id;
  const Icon = statuses[p.health];
  const health = t.health[p.health];
  return <div role="listitem" className="project-row" onClick={event => {
    const target = event.target as Element;
    if (!event.currentTarget.contains(target) || target.closest(".stage-trigger")) return;
    event.currentTarget.querySelector<HTMLElement>(".project-name")?.focus({ preventScroll: true });
    open(p.id);
  }}>
    <button className="project-name" data-id={p.id} aria-current={selected || undefined}
      aria-describedby={p.waiting || p.deadlines.some(d => !d.verified) ? markersId : undefined}
      aria-label={[p.name, subtitle, health].filter(Boolean).join(", ")}>
      <span className={p.health} title={health}><Icon size={17}/></span>
      <span className="min-w-0 grow">
        <span className="block truncate" title={p.name}>{p.name}</span>
        {subtitle && <span className="project-subtitle block truncate" title={subtitle}>{subtitle}</span>}
      </span>
      <Markers project={p} id={markersId}/>
    </button>
    <span className="row-label">{label && colorLabel && <><span className="sr-only">{label.name}</span><ColorLabel name={colorLabel}/></>}</span>
    <StageMenu project={p}/>
    <span className="next-step truncate" title={next?.title}>{p.health !== "done" && (next?.title ?? t.noOpenTasks)}</span>
    <Progress project={p}/><Countdown project={p}/>
  </div>;
}
