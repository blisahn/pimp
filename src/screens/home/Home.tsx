import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Checkbox } from "@/components/ui/checkbox";
import { useState, type Ref } from "react";
import { ChevronDown, CalendarClock, Clock3, GraduationCap, MessageCircle, Plus, Sun, Users } from "lucide-react";
import { Country, dateText, Progress, StagePill, Status, statuses, Tick } from "@/components/common";
import { Button } from "@/components/ui/button";
import { ProjectForm } from "@/components/forms/Forms";
import type { Health, Id, Project, Task } from "@/lib/model";
import { useApp } from "@/lib/state";

function FocusTask({ task, ref }: { task: Task; ref?: Ref<HTMLDivElement> }) {
  const present = useIsPresent();
  const reduced = useReducedMotion();
  return <motion.div ref={ref} layout="position" className="today-task" aria-hidden={!present} inert={!present}
    transition={{ layout: { duration: reduced ? 0 : 0.24, ease: [0.7, 0, 0.35, 1] } }}
    exit={{ opacity: [1, 1, 0], x: [0, 0, 12], transition: { duration: reduced ? 0 : 0.22, times: [0, 0.52, 1] } }}>
    {present ? <Tick task={task}/> : <Checkbox checked tabIndex={-1}/>}
    <span className="truncate" title={task.title}>{task.title}</span>
    {task.due && <small><Clock3 size={14}/>{dateText(task.due)}</small>}
    <small><Users size={14}/>{task.project_ids.length} proje</small>
  </motion.div>;
}

function Today() {
  const { snapshot } = useApp();
  return <section className="panel today">
    <header><h2><Sun size={20}/>Bugün</h2><span>{dateText(snapshot.today)}</span></header>
    {!snapshot.focus.length && <p>Bugün için öncelikli görev yok.</p>}
    <AnimatePresence mode="popLayout" initial={false}>
      {snapshot.focus.slice(0, 5).map(id =>
        <FocusTask key={id} task={snapshot.tasks.find(t => t.id === id)!}/>)}
    </AnimatePresence>
  </section>;
}

function Countdown({ project: p }: { project: Project }) {
  const days = p.days_left;
  if (days === null) return <span className="countdown">Son tarih yok</span>;
  const matching = p.deadlines.filter(d => d.days_left === days);
  return <span className="countdown" title={matching.map(d => d.label).join(" · ")}>
    <strong className={p.health}>
      {days === 0 ? "Bugün" : days < 0 ? `${-days} gün geçti` : `${days} gün kaldı`}
    </strong>
    {matching[0] && dateText(matching[0].date)}
  </span>;
}

function StageMenu({ project: p }: { project: Project }) {
  const { snapshot, apply, loading } = useApp();
  const { stages } = snapshot.areas.find(area => area.id === p.area_id)!;
  const current = stages.find(stage => stage.id === p.stage_id);
  return <DropdownMenu>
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

function ProjectRow({ project: p, open }: { project: Project; open: (id: Id) => void }) {
  const { snapshot } = useApp();
  const next = snapshot.tasks.find(t => t.id === p.next_task);
  const unverified = p.deadlines.filter(d => !d.verified).map(d => d.label + " tarihi doğrulanmadı");
  const waiting = p.waiting && "Yanıt bekleniyor: " + p.waiting;
  const markersId = `project-${p.id}-markers`;
  return <motion.tr layout="position" data-health={p.health} onClick={event => {
    // Radix menu events also bubble through the React tree from the portal.
    const target = event.target as Element;
    if (event.currentTarget.contains(target) && !target.closest(".stage-trigger")) open(p.id);
  }}>
    <th scope="row">
      <button className="program" aria-describedby={waiting || unverified.length ? markersId : undefined}
        aria-label={[p.name, p.institution, statuses[p.health][0]].filter(Boolean).join(", ")}>
        <span className="min-w-0">
          <span className="block truncate" title={p.name}>{p.name}</span>
          <span className="institution block truncate" title={p.institution}>{p.institution}</span>
        </span>
        <span className="markers" id={markersId}>
          {waiting && <span title={waiting}><MessageCircle size={15}/><span className="sr-only">{waiting}</span></span>}
          {!!unverified.length && <span title={unverified.join(" · ")}><CalendarClock size={15}/>
            {unverified.map((text, index) => <span className="sr-only" key={index}>{text}</span>)}
          </span>}
        </span>
      </button>
    </th>
    <td><Country name={p.country}/></td>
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
    const id = await apply({ type: "create_area", name: "Yüksek Lisans", stages: [
      { name: "Araştırılıyor", closed: false }, { name: "Hazırlanıyor", closed: false },
      { name: "Gönderildi", closed: true }, { name: "Sonuçlandı", closed: true },
    ] });
    if (id != null) start(id);
  }
  return <div className="centered">
    <GraduationCap size={46} className="text-primary"/>
    <h1>Hoş geldin!</h1><p>Yüksek lisans başvurularını tek yerde takip et.</p>
    <Button size="lg" disabled={loading} onClick={create}><Plus/>Yüksek Lisans alanını oluştur</Button>
  </div>;
}

export function Home({ open }: { open: (id: Id) => void }) {
  const { snapshot } = useApp();
  const [area, setArea] = useState<Id | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [creating, setCreating] = useState<Id | null>(null);
  if (!snapshot.areas.length) return <Welcome start={setCreating}/>;
  const projects = snapshot.projects.filter(p => !area || p.area_id === area);
  const visible = projects.filter(p => !health || p.health === health);
  return <>
    <header className="page-header"><h1>Genel durum</h1>
      <Button size="lg" onClick={() => setCreating(area ?? snapshot.areas[0]!.id)}><Plus/>Yeni proje</Button>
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
      {snapshot.areas.length > 1 && <select aria-label="Alana göre filtrele" value={area ?? ""}
        onChange={e => setArea(Number(e.target.value) || null)}>
        <option value="">Tüm alanlar</option>
        {snapshot.areas.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select>}
    </header>
    <table className="projects" aria-label="Projeler">
      <thead><tr>
        {["Program", "Ülke", "Aşama", "Durum", "Son tarih", "İlerleme", "Sonraki adım"].map(label =>
          <th scope="col" key={label}>{label}</th>)}
      </tr></thead>
      <tbody>{visible.map(p => <ProjectRow key={p.id} project={p} open={open}/>)}</tbody>
    </table>
    {!visible.length && <p>{snapshot.projects.length ? "Bu filtrelere uygun proje yok." : "İlk projeni ekle."}</p>}
    {creating !== null && <ProjectForm areaId={creating} close={() => setCreating(null)}
      created={id => { setHealth(null); setArea(null); open(id); }}/>}
  </>;
}
