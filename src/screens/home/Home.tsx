import { SelectField } from "@/components/forms/SelectField";
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Checkbox } from "@/components/ui/checkbox";
import { useState, type Ref } from "react";
import { ChevronDown, Clock3, GraduationCap, Plus, Sun, Users } from "lucide-react";
import { Countdown, Markers, ColorLabel, dateText, Progress, StagePill, Status, statuses, Tick } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { ProjectForm } from "@/components/forms/Forms";
import type { Health, Id, Project, Task } from "@/lib/model";
import { defaultApplicationStages } from "@/lib/areas";
import { coloredField, projectFieldValues } from "@/lib/fields";
import { useApp, useRefreshHold } from "@/lib/state";
import { Areas } from "./Areas";

function FocusTask({ task, ref, layoutKey }: { task: Task; ref?: Ref<HTMLDivElement>; layoutKey: string }) {
  const { snapshot } = useApp();
  const present = useIsPresent();
  const reduced = useReducedMotion();
  const programs = task.project_ids.flatMap(id => {
    const project = snapshot.projects.find(p => p.id === id);
    return project ? [project.name] : [];
  });
  return <motion.div ref={ref} layout="position" layoutDependency={layoutKey} className="today-task" aria-hidden={!present} inert={!present}
    transition={{ layout: { duration: reduced ? 0 : 0.24, ease: [0.7, 0, 0.35, 1] } }}
    variants={{ exit: (background: boolean) => background ? { opacity: 0, transition: { duration: 0 } } :
      { opacity: [1, 1, 0], x: [0, 0, 12], transition: { duration: reduced ? 0 : 0.22, times: [0, 0.52, 1] } } }}
    exit="exit">
    {present ? <Tick task={task}/> : <Checkbox checked tabIndex={-1}/>}
    <span className="truncate" title={task.title}>{task.title}</span>
    {task.due && <small><Clock3 size={14}/>{dateText(task.due)}</small>}
    <small className="max-w-[35%]">
      <Users size={14} className="shrink-0"/>
      {programs.length === 1 ? <span className="truncate" title={programs[0]}>{programs[0]}</span> :
        <Tooltip>
          <TooltipTrigger asChild><span tabIndex={0}>{programs.length} proje</span></TooltipTrigger>
          <TooltipContent><ul>{programs.map((program, index) => <li key={index}>{program}</li>)}</ul></TooltipContent>
        </Tooltip>}
    </small>
  </motion.div>;
}

function Today() {
  const { snapshot, writeRevision, background } = useApp();
  const [expanded, expand] = useState(false);
  const count = snapshot.focus.length;
  const ids = expanded ? snapshot.focus : snapshot.focus.slice(0, 5);
  return <section className="panel today">
    <header><h2><Sun size={20}/>Bugün</h2><span>{dateText(snapshot.today)}</span></header>
    {!snapshot.focus.length && <p>Bugün için öncelikli görev yok.</p>}
    <TooltipProvider>
      <AnimatePresence mode="popLayout" initial={false} custom={background}>
        {ids.map(id => <FocusTask key={id} task={snapshot.tasks.find(t => t.id === id)!}
          layoutKey={`${writeRevision}:${expanded}`}/>)}
      </AnimatePresence>
    </TooltipProvider>
    {count > 5 && <Button variant="ghost" aria-expanded={expanded} onClick={() => expand(!expanded)}>
      {expanded ? "Daha az göster" : `Tümünü göster (${count})`}
    </Button>}
  </section>;
}

function StageMenu({ project: p }: { project: Project }) {
  const { snapshot, apply, loading } = useApp();
  const [open, setOpen] = useState(false);
  useRefreshHold(open);
  const { stages } = snapshot.areas.find(area => area.id === p.area_id)!;
  const current = stages.find(stage => stage.id === p.stage_id);
  return <DropdownMenu open={open} onOpenChange={setOpen}>
    <DropdownMenuTrigger className="stage-trigger" disabled={loading}
      aria-label={`${p.name} aşaması: ${current?.name}`}>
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

function ProjectRow({ project: p, open, layoutKey, showLabel }: {
  project: Project; open: (id: Id) => void; layoutKey: string; showLabel: boolean;
}) {
  const { snapshot } = useApp();
  const { subtitle, colorLabel } = projectFieldValues(snapshot.areas.find(a => a.id === p.area_id)!, p);
  const next = snapshot.tasks.find(t => t.id === p.next_task);
  const markersId = `project-${p.id}-markers`;
  return <motion.tr layout="position" layoutDependency={layoutKey} data-health={p.health} onClick={event => {
    // Radix menu events also bubble through the React tree from the portal.
    const target = event.target as Element;
    if (event.currentTarget.contains(target) && !target.closest(".stage-trigger")) open(p.id);
  }}>
    <th scope="row">
      <button className="project-name" aria-describedby={p.waiting || p.deadlines.some(d => !d.verified) ? markersId : undefined}
        aria-label={[p.name, subtitle, statuses[p.health][0]].filter(Boolean).join(", ")}>
        <span className="min-w-0">
          <span className="block truncate" title={p.name}>{p.name}</span>
          {subtitle && <span className="project-subtitle block truncate" title={subtitle}>{subtitle}</span>}
        </span>
        <Markers project={p} id={markersId}/>
      </button>
    </th>
    {showLabel && <td><ColorLabel name={colorLabel}/></td>}
    <td><StageMenu project={p}/></td>
    <td><Status health={p.health}/></td>
    <td><Countdown project={p}/></td>
    <td><Progress project={p}/></td>
    <td className="truncate" title={next?.title}>{next?.title ?? "Açık görev yok"}</td>
  </motion.tr>;
}

function Welcome({ start }: { start: (id: Id) => void }) {
  const { loading, apply } = useApp();
  async function create() {
    const id = await apply({ type: "create_area", name: "Yüksek Lisans", stages: defaultApplicationStages });
    if (id != null) start(id);
  }
  return <div className="centered">
    <GraduationCap size={46} className="text-primary"/>
    <h1>Hoş geldin!</h1><p>Yüksek lisans başvurularını tek yerde takip et.</p>
    <Button size="lg" disabled={loading} onClick={create}><Plus/>Yüksek Lisans alanını oluştur</Button>
  </div>;
}

export function Home({ open }: { open: (id: Id) => void }) {
  const { snapshot, writeRevision } = useApp();
  const [area, setArea] = useState<Id | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [creating, setCreating] = useState<Id | null>(null);
  if (!snapshot.areas.length) return <Welcome start={setCreating}/>;
  const projects = snapshot.projects.filter(p => !area || p.area_id === area);
  const visible = projects.filter(p => !health || p.health === health);
  const areas = snapshot.areas.filter(a => area === null || a.id === area);
  const label = areas.length === 1 ? coloredField(areas[0]!)?.name
    : areas.some(coloredField) ? "Etiket" : undefined;
  return <>
    <header className="page-header"><h1>Genel durum</h1>
      <div className="flex items-center gap-2">
        <Areas deleted={id => { if (area === id) setArea(null); }}/>
        <Button size="lg" onClick={() => setCreating(area ?? snapshot.areas[0]!.id)}><Plus/>Yeni proje</Button>
      </div>
    </header>
    <div className="filters" role="group" aria-label="Duruma göre filtrele">
      <button aria-pressed={!health} onClick={() => setHealth(null)}>Tümü <b>{projects.length}</b></button>
      {(Object.keys(statuses) as Health[]).map(key => <button key={key} aria-pressed={health === key}
        onClick={() => setHealth(key === health ? null : key)}>
        <Status health={key}/>{" "}<b>{projects.filter(p => p.health === key).length}</b>
      </button>)}
    </div>
    <Today/>
    <header className="project-header"><h2>Projeler</h2>
      {snapshot.areas.length > 1 && <SelectField label="Alana göre filtrele" hideLabel value={area == null ? "all" : String(area)}
        onValueChange={value => setArea(value === "all" ? null : Number(value))}
        options={[
          { value: "all", label: "Tüm alanlar" },
          ...snapshot.areas.map(a => ({ value: String(a.id), label: a.name })),
        ]}/>}
    </header>
    <table className="projects" aria-label="Projeler">
      <thead><tr>
        <th scope="col">Proje</th>
        {label && <th scope="col" className="col-label">{label}</th>}
        <th scope="col" className="col-stage">Aşama</th>
        <th scope="col" className="col-health">Durum</th>
        <th scope="col" className="col-deadline">Son tarih</th>
        <th scope="col" className="col-progress">İlerleme</th>
        <th scope="col">Sonraki adım</th>
      </tr></thead>
      <tbody>{visible.map(p => <ProjectRow key={p.id} project={p} open={open} showLabel={!!label}
        layoutKey={`${writeRevision}:${area}:${health}`}/>)}</tbody>
    </table>
    {!visible.length && <p>{snapshot.projects.length ? "Bu filtrelere uygun proje yok." : "İlk projeni ekle."}</p>}
    {creating !== null && <ProjectForm areaId={creating} close={() => setCreating(null)}
      created={id => { setHealth(null); setArea(null); open(id); }}/>}
  </>;
}
