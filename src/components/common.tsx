import { CircleAlert, CircleCheck, CircleDashed, TriangleAlert } from "lucide-react";
import { Checkbox } from "./ui/checkbox";
import type { Health, Project, Task } from "@/lib/model";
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

export function Country({ name }: { name: string }) {
  if (!name) return null;
  let hash = 0;
  for (const char of name.trim().toLocaleLowerCase("tr-TR")) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return <span className="country" style={{ backgroundColor: `hsl(${hash % 360} 62% 93%)` }}>{name}</span>;
}

export function Tick({ task }: { task: Task }) {
  const { apply, loading } = useApp();
  return <Checkbox aria-label={task.title} checked={!!task.done_at} disabled={loading}
    onCheckedChange={value => void apply({ type: "set_task_done", id: task.id, done: value === true })}/>;
}

export function Progress({ project: p }: { project: Project }) {
  return <span className="progress">
    <progress aria-label="Tamamlanan görevler" value={p.tasks_done} max={p.tasks_total || 1}/>
    <span>{p.tasks_done}/{p.tasks_total}</span>
  </span>;
}
