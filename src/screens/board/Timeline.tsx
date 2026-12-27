import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { dateText, labelColor } from "@/components/common";
import { deadlineDay } from "@/lib/deadlines";
import { projectFieldValues } from "@/lib/fields";
import type { Deadline, Id, Project } from "@/lib/model";
import { useApp } from "@/lib/state";
import { shift } from "./events";

const duration = 12 * 7;
const position = (day: number) => `${Math.max(0, Math.min(day, duration)) / duration * 100}%`;

// Reserve a 20px slot for a diamond or a count. Merge adjacent collisions transitively.
function milestones(deadlines: Deadline[], width: number) {
  const groups: Deadline[][] = [];
  for (const d of deadlines) {
    const last = groups.at(-1);
    if (last && (d.days_left - last.at(-1)!.days_left) * width < 20 * duration) last.push(d);
    else groups.push([d]);
  }
  return groups.map((group, i) => {
    const d = group[0]!;
    const before = d.days_left - (groups[i - 1]?.[0]?.days_left ?? 0);
    const after = (groups[i + 1]?.[0]?.days_left ?? duration) - d.days_left;
    const flipped = i === groups.length - 1 && after < 21 && before > after;
    const shared = i === groups.length - 2 && duration - groups[i + 1]![0]!.days_left < 21;
    const room = flipped ? (i ? before / 2 : before) : shared ? after / 2 : after;
    return { d, group, flipped, room: `max(0px, calc(${room / duration * 100}% - 22px))` };
  });
}

function Legend({ projects }: { projects: Project[] }) {
  const { snapshot: { tasks, local_date: today } } = useApp();
  const end = shift(today, duration);
  const dots = tasks.some(t => t.due && !t.done_at && t.due >= today && t.due < end &&
    projects.some(p => t.project_ids.includes(p.id)));
  return <div className="timeline-legend">
    <span><i className="legend-bar"/>İlk son tarihe kalan süre, koyu kısım biten görevler</span>
    {projects.some(p => p.deadlines.filter(d => !d.passed).length > 1) &&
      <span><i className="legend-milestone"/>Projenin sonraki son tarihleri</span>}
    {dots && <span><i className="legend-dot"/>Tarihli görev</span>}
  </div>;
}

export function Timeline({ projects, open }: { projects: Project[]; open: (id: Id) => void }) {
  const { snapshot: { areas, tasks, local_date: today } } = useApp();
  const axis = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = axis.current!;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    setWidth(node.getBoundingClientRect().width);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const days = Array.from({ length: duration }, (_, i) => shift(today, i));
  return <div className="timeline">
    <div className="time-row"><span>Proje</span><div ref={axis} className="weeks-axis">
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
              {p.health !== "done" && !!late.length && <span className="past late" title={late.map(d => d.label + " · " + dateText(deadlineDay(d))).join(", ")}>Gecikmiş ({late.length})
                <span className="sr-only">{late.map(d => d.label + " · " + dateText(deadlineDay(d))).join(", ")}</span>
              </span>}
              {milestones(dates.filter(d => d !== next && !d.passed && d.days_left >= 0 && d.days_left < duration), width)
                .map(({ d, group, flipped, room }) => {
                  const title = group.map(item => item.label + " · " + dateText(deadlineDay(item))).join(", ");
                  const at = position(d.days_left);
                  return <span key={d.id} role="img" aria-label={title} title={title}>
                    <span className="milestone" style={{ left: at }}>{group.length > 1 && group.length}</span>
                    <span className="milestone-label" style={{ maxWidth: room,
                      ...(flipped ? { right: `calc(100% - ${at} + 12px)` } : { left: `calc(${at} + 12px)` }) }}>{group.length === 1 ? title.slice(0, -5) : title}</span>
                  </span>;
                })}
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
    <Legend projects={projects}/>
  </div>;
}
