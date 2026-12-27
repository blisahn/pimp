import { useState } from "react";
import { ArrowRight, CalendarClock, Clock3, GraduationCap, MessageCircle, Plus, Sun, Users } from "lucide-react";
import { Country, dateText, Progress, Status, statuses, Tick } from "@/components/common";
import { Button } from "@/components/ui/button";
import { ProjectForm } from "@/components/forms/Forms";
import type { Health, Id, Project } from "@/lib/model";
import { useApp } from "@/lib/state";

function Today() {
  const { snapshot } = useApp();
  return <section className="panel today">
    <header><h2><Sun size={20}/>Bugün</h2><span>{dateText(snapshot.today)}</span></header>
    {!snapshot.focus.length && <p>Bugün için öncelikli görev yok.</p>}
    {snapshot.focus.slice(0, 5).map(id => {
      const task = snapshot.tasks.find(t => t.id === id)!;
      return <div key={id} className="today-task">
        <Tick task={task}/><span>{task.title}</span>
        {task.due && <small><Clock3 size={14}/>{dateText(task.due)}</small>}
        <small><Users size={14}/>{task.project_ids.length} proje</small>
      </div>;
    })}
  </section>;
}

function Countdown({ project: p }: { project: Project }) {
  const days = p.days_left;
  if (days === null) return <span className="countdown">Son tarih yok</span>;
  const matching = p.deadlines.filter(d => d.days_left === days);
  return <span className="countdown">
    <strong className={p.health}>
      {days === 0 ? "Bugün" : days < 0 ? `${-days} gün geçti` : `${days} gün kaldı`}
    </strong>
    {matching.map(d => d.label).join(" · ")}
  </span>;
}

function Card({ project: p, open }: { project: Project; open: (id: Id) => void }) {
  const { snapshot } = useApp();
  const stage = snapshot.areas.find(a => a.id === p.area_id)?.stages.find(s => s.id === p.stage_id);
  const next = snapshot.tasks.find(t => t.id === p.next_task);
  const unverified = p.deadlines.filter(d => !d.verified);
  const hasMarkers = !!p.waiting || unverified.length > 0;
  const markersId = `project-${p.id}-markers`;
  return <button className="panel project-card" aria-describedby={hasMarkers ? markersId : undefined}
    aria-label={[p.name, p.institution, statuses[p.health][0]].filter(Boolean).join(", ")} onClick={() => open(p.id)}>
    <span className="split"><Status health={p.health}/><Country name={p.country}/></span>
    <span className="program">{p.name}</span>
    <span className="institution">{p.institution}</span>
    <span className="split stage-line"><span>{stage?.name}</span><Countdown project={p}/></span>
    {hasMarkers && <span className="markers" id={markersId}>
      {p.waiting && <span title={p.waiting}><MessageCircle size={14}/>Yanıt bekleniyor</span>}
      {unverified.map(d => <span key={d.id}><CalendarClock size={14}/>{d.label} tarihi doğrulanmadı</span>)}
    </span>}
    <span className="card-bottom">
      <Progress project={p}/>
      <span className="next"><ArrowRight size={16}/>{next?.title ?? "Açık görev yok"}</span>
    </span>
  </button>;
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
    <div className="cards">{visible.map(p => <Card key={p.id} project={p} open={open}/>)}</div>
    {!visible.length && <p>{snapshot.projects.length ? "Bu filtrelere uygun proje yok." : "İlk projeni ekle."}</p>}
    {creating !== null && <ProjectForm areaId={creating} close={() => setCreating(null)}
      created={id => { setHealth(null); setArea(null); open(id); }}/>}
  </>;
}
