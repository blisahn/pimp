import { useI18n } from "@/lib/i18n";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { motion } from "motion/react";
import { notifyWithUndo } from "@/lib/i18n/notifications";
import { Button } from "./ui/button";
import { Star, CalendarClock, Check, MessageCircle, CircleAlert, CircleCheck, CircleDashed, TriangleAlert } from "lucide-react";
import { Checkbox } from "./ui/checkbox";
import type { Deadline, Health, Project, Task, Stage } from "@/lib/model";
import { useApp } from "@/lib/state";
import { deadlineDay } from "@/lib/deadlines";

export const statuses = {
  late: CircleAlert,
  at_risk: TriangleAlert,
  on_track: CircleDashed,
  done: CircleCheck,
} as const;

export function Status({ health }: { health: Health }) {
  const { t } = useI18n();
  const Icon = statuses[health];
  return <span className={`status ${health}`}><Icon size={15}/>{t.health[health]}</span>;
}

function timeText(time: string) {
  return time.endsWith(":00") ? time.slice(0, 5) : time;
}

export function DeadlineText({ deadline: d }: { deadline: Deadline }) {
  const { t, dates } = useI18n();
  return <>
    <strong>{d.label}</strong>
    <p>{dates.date(d.date)} · {d.time ? timeText(d.time) : t.timeMissing} · {d.zone ?? t.zoneMissing}</p>
    {d.local && <p>{t.localTime(dates.date(d.local), timeText(d.local.slice(11, 19)))}</p>}
    <small className={d.verified ? "on_track" : "at_risk"}>{d.verified ? t.verified : t.unverified}</small>
  </>;
}

const preferredLabels = [
  "almanya", "hollanda", "italya", "isveç", "fransa", "ispanya",
  "tayvan", "abd", "avrupa", "japonya", "güney kore", "ingiltere", "kanada", "isviçre", "çin",
  "finlandiya", "danimarka", "avusturya", "belçika", "norveç", "türkiye",
];

export function labelColor(name = "") {
  const key = name.trim().toLowerCase().replaceAll("i\u0307", "i");
  if (!key) return "var(--label-default)";
  const known = preferredLabels.indexOf(key);
  let hash = 0;
  for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const index = known >= 0 ? known : hash % preferredLabels.length;
  return `var(--label-${index})`;
}

export function labelDecoration(name?: string) {
  return `var(--label-decoration, ${labelColor(name)})`;
}

export function ColorLabel({ name }: { name?: string }) {
  if (!name?.trim()) return null;
  return <span className="color-label" title={name}>
    <i style={{ background: labelColor(name) }}/><span className="truncate">{name}</span>
  </span>;
}

export function StagePill({ stages, id }: { stages: Stage[]; id: number }) {
  const index = stages.findIndex(stage => stage.id === id);
  return <span className="stage" data-tone={index % 6} title={stages[index]?.name}>
    <span className="truncate">{stages[index]?.name}</span>
  </span>;
}

export function TaskDate({ task }: { task: Task }) {
  const { t, dates } = useI18n();
  return task.due && <span className={task.overdue ? "late" : undefined}>
    {task.overdue ? t.overdueDate(dates.date(task.due)) : dates.date(task.due)}
  </span>;
}

export function TaskStar({ task }: { task: Task }) {
  const { t } = useI18n();
  const { apply, loading } = useApp();
  return <Button variant="ghost" size="icon-sm" disabled={loading} aria-pressed={task.starred}
    aria-label={(task.starred ? t.unstar : t.star)(task.title)}
    onClick={() => apply({ type: "set_task_starred", id: task.id, starred: !task.starred })}>
    <Star fill={task.starred ? "currentColor" : "none"} className={task.starred ? "text-star" : "text-muted-foreground"}/>
  </Button>;
}

export function Tick({ task }: { task: Task }) {
  const { apply, loading, undo } = useApp();
  return <Checkbox aria-label={task.title} checked={!!task.done_at} disabled={loading}
    onCheckedChange={async value => {
      const saved = await apply({ type: "set_task_done", id: task.id, done: value === true });
      const count = task.project_ids.length;
      if (saved !== undefined && value === true) {
        notifyWithUndo(t => count > 1 ? t.completedSharedTask(count) : t.completedTask(task.title),
          undo({ type: "set_task_done", id: task.id, done: false }));
      }
    }}/>;
}

export function Progress({ project: p }: { project: Project }) {
  const { t } = useI18n();
  return <span className="progress">
    <span className="track" role="progressbar" aria-label={t.tasksCompleted}
      aria-valuenow={p.tasks_done} aria-valuemax={p.tasks_total || 1}>
      <motion.span initial={false} animate={{ scaleX: p.tasks_done / (p.tasks_total || 1) }}/>
    </span>
    <span>{p.tasks_done}/{p.tasks_total}</span>
  </span>;
}

export function Countdown({ project: p }: { project: Project }) {
  const { t, dates } = useI18n();
  const days = p.days_left;
  if (days === null) return <span className="countdown">{t.noDeadline}</span>;
  const matching = p.deadlines.filter(d => d.days_left === days);
  const deadline = matching.find(d => !d.passed) ?? matching.at(-1);
  return <span className="countdown" title={matching.map(d => d.label).join(" · ")}>
    {p.health !== "done" && <strong className={p.health}>
      {days === 0 ? t.today : days < 0 ? t.daysPassed(-days) : t.daysLeft(days)}
    </strong>}
    {deadline && dates.date(deadlineDay(deadline))}
  </span>;
}

export function Markers({ project: p, id }: { project: Project; id?: string }) {
  const { t } = useI18n();
  const unverified = p.deadlines.filter(d => !d.verified).map(d => t.unverifiedDeadline(d.label));
  const waiting = p.waiting && t.waitingNote(p.waiting);
  return <span className="markers" id={id}>
    {waiting && <span title={waiting}><MessageCircle size={15}/><span className="sr-only">{waiting}</span></span>}
    {!!unverified.length && <span title={unverified.join(" · ")}><CalendarClock size={15}/>
      {unverified.map((text, index) => <span className="sr-only" key={index}>{text}</span>)}
    </span>}
  </span>;
}

/** True for a moment after the user finishes the last open item; never on load, refresh or deletion. */
export function useCelebration(done: number, total: number) {
  const { finishedId } = useApp();
  const [celebrating, celebrate] = useState(false);
  const previous = useRef({ done, total });
  useEffect(() => {
    const before = previous.current;
    previous.current = { done, total };
    if (done < total || finishedId === undefined) celebrate(false);
    else if (before.done < before.total && done > before.done) celebrate(true);
  }, [done, total, finishedId]);
  useEffect(() => {
    if (!celebrating) return;
    const timer = window.setTimeout(() => celebrate(false), 1200);
    return () => window.clearTimeout(timer);
  }, [celebrating]);
  return celebrating;
}

const confetti = ["var(--hero-highlight)", "var(--primary)", "var(--confetti-mid, var(--label-4))", "var(--confetti-deep, var(--label-3))"];

export function CompletionRing({ done, total, label, celebrating }: {
  done: number; total: number; label: string; celebrating: boolean;
}) {
  const { t } = useI18n();
  if (!total) return null;
  const fraction = done / total;
  if (done === total) return <span className="completion-ring full" role="img" data-celebrating={celebrating || undefined}
    aria-label={t.completionLabel(label, done, total)}>
    <Check strokeWidth={3.5}/>
    {celebrating && <span className="confetti">
      {Array.from({ length: 16 }, (_, i) => <i key={i} style={{ background: confetti[i % 4],
        "--angle": i * 22.5 + "deg", "--distance": 60 + i % 3 * 24 + "px" } as CSSProperties}/>)}
    </span>}
  </span>;
  return <span className="completion-ring" role="img" aria-label={t.completionLabel(label, done, total)}
    style={{ backgroundImage: `radial-gradient(closest-side, var(--surface) 76%, transparent 78%),
      conic-gradient(var(--fill) ${fraction * 100}%, var(--rest) 0)` }}>
    {done}/{total}
  </span>;
}
