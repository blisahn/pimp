import { motion } from "motion/react";
import { CircleAlert, CircleCheck, CircleDashed, TriangleAlert } from "lucide-react";
import { Checkbox } from "./ui/checkbox";
import type { Health, Project, Task, Stage } from "@/lib/model";
import { useApp } from "@/lib/state";

export const statuses = {
  late: ["Gecikmiş", CircleAlert],
  at_risk: ["Riskli", TriangleAlert],
  on_track: ["Yolunda", CircleDashed],
  done: ["Tamamlandı", CircleCheck],
} as const;

export function Status({ health }: { health: Health }) {
  const [name, Icon] = statuses[health];
  return <span className={`status ${health}`}><Icon size={15}/>{name}</span>;
}

const dateFormat = new Intl.DateTimeFormat("tr-TR", {
  day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
});
export function dateText(date: string) {
  return dateFormat.format(new Date(date.slice(0, 10) + "T00:00:00Z"));
}

const countries = [
  "almanya", "hollanda", "italya", "isveç", "fransa", "ispanya",
  "finlandiya", "danimarka", "avusturya", "belçika", "norveç", "türkiye",
];

export function Country({ name }: { name: string }) {
  const key = name.trim().toLowerCase().replaceAll("i\u0307", "i");
  if (!key) return null;
  const known = countries.indexOf(key);
  let hash = 0;
  for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const index = known >= 0 ? known : hash % countries.length;
  return <span className="country" title={name}>
    <i style={{ background: `var(--country-${index})` }}/><span className="truncate">{name}</span>
  </span>;
}

export function StagePill({ stages, id }: { stages: Stage[]; id: number }) {
  const index = stages.findIndex(stage => stage.id === id);
  return <span className="stage" data-tone={index % 6} title={stages[index]?.name}>
    <span className="truncate">{stages[index]?.name}</span>
  </span>;
}

export function Tick({ task }: { task: Task }) {
  const { apply, loading } = useApp();
  return <Checkbox aria-label={task.title} checked={!!task.done_at} disabled={loading}
    onCheckedChange={value => void apply({ type: "set_task_done", id: task.id, done: value === true })}/>;
}

export function Progress({ project: p }: { project: Project }) {
  return <span className="progress">
    <span className="track" role="progressbar" aria-label="Tamamlanan görevler"
      aria-valuenow={p.tasks_done} aria-valuemax={p.tasks_total || 1}>
      <motion.span initial={false} animate={{ scaleX: p.tasks_done / (p.tasks_total || 1) }}/>
    </span>
    <span>{p.tasks_done}/{p.tasks_total}</span>
  </span>;
}
