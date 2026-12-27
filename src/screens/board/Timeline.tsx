import type { CSSProperties } from "react";
import { dateText, labelColor } from "@/components/common";
import { deadlineDay } from "@/lib/deadlines";
import { projectFieldValues } from "@/lib/fields";
import type { Id, Project } from "@/lib/model";
import { useApp } from "@/lib/state";
import { shift } from "./events";

const duration = 12 * 7;
const position = (day: number) => `${Math.max(0, Math.min(day, duration)) / duration * 100}%`;

export function Timeline({ projects, open }: { projects: Project[]; open: (id: Id) => void }) {
  const { snapshot: { areas, tasks, today } } = useApp();
  const days = Array.from({ length: duration }, (_, i) => shift(today, i));
  return <div className="timeline">
    <div className="time-row"><span>Proje</span><div className="weeks-axis">
      {[0, 14, 28, 42, 56, 70].map(i => <span key={i}>{i ? dateText(days[i]!).slice(0, -5) : "Bugün"}</span>)}
    </div></div>
    {[true, false].map(dated => {
      const group = projects.filter(p => !!p.deadlines.length === dated);
      if (!group.length) return null;
      return <section key={String(dated)}>
        {!dated && <h2>Tarihi olmayanlar</h2>}
        {group.map(p => {
          const area = areas.find(a => a.id === p.area_id)!;
          const color = labelColor(projectFieldValues(area, p).colorLabel);
          const dates = p.deadlines;
          // The core supplies the countdown and orders deadlines by local day and instant.
          const next = dates.find(d => !d.passed && d.days_left === p.days_left) ?? dates.at(-1);
          const late = dates.filter(d => d.passed);
          const style = {
            "--end": position(next?.passed ? 0 : p.days_left ?? 0),
            "--fill": `${p.tasks_done / (p.tasks_total || 1) * 100}%`,
            "--tone": color,
          } as CSSProperties;
          return <button key={p.id} className="time-row" onClick={() => open(p.id)}>
            <span className="truncate" title={p.name}><strong>{p.name}</strong>
              <small className="block">{area.stages.find(s => s.id === p.stage_id)?.name}</small>
            </span>
            <span className="axis" style={style}>
              {next && <>
                <span className="time-bar" title={next.label}><span className="sr-only">{p.tasks_done}/{p.tasks_total}</span></span>
                <span className={`time-label ${p.health}`}>{dateText(deadlineDay(next))}</span>
              </>}
              {!!late.length && <span className="past late" title={late.map(d => d.label + " · " + dateText(deadlineDay(d))).join(", ")}>Gecikmiş ({late.length})
                <span className="sr-only">{late.map(d => d.label + " · " + dateText(deadlineDay(d))).join(", ")}</span>
              </span>}
              {dates.map(d => d !== next && !d.passed && d.days_left >= 0 && d.days_left < duration &&
                <span key={d.id} role="img" className="milestone" style={{ left: position(d.days_left) }}
                  title={d.label + " · " + dateText(deadlineDay(d))} aria-label={d.label + " · " + dateText(deadlineDay(d))}/>)}
              {tasks.map(t => {
                if (!t.due || t.done_at || !t.project_ids.includes(p.id)) return null;
                const index = days.indexOf(t.due);
                if (index < 0) return null;
                const title = t.title + " · " + dateText(t.due);
                return <span key={t.id} role="img" className="task-dot" title={title} aria-label={title} style={{ left: position(index) }}/>;
              })}
            </span>
          </button>;
        })}
      </section>;
    })}
  </div>;
}
