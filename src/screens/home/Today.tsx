import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";
import { Checkbox } from "@/components/ui/checkbox";
import { useState, type Ref } from "react";
import { Clock3, GraduationCap, Plus, Sun, Users } from "lucide-react";
import { dateText, Tick } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { Id, Task } from "@/lib/model";
import { defaultApplicationStages } from "@/lib/areas";
import { useApp } from "@/lib/state";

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

export function Today() {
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

export function Welcome({ start }: { start: (id: Id) => void }) {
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
