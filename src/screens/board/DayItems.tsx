import { useI18n } from "@/lib/i18n";
import { useRef, useState } from "react";
import { ListChecks } from "lucide-react";
import { ColorLabel, labelDecoration, DeadlineText, Progress, StagePill, Status, statuses } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { projectFieldValues } from "@/lib/fields";
import { useApp, useRefreshHold } from "@/lib/state";
import type { Id } from "@/lib/model";
import { eventTime, type DayItem, type Entry } from "./events";

interface Options {
  selected?: Id;
  open: (id: Id) => void;
}

/** Lines an event may use: 1 name and time, 2 adds stage and progress, 3 gives each its own room. */
type Lines = 1 | 2 | 3;

function EventButton({ entry, selected, open, lines }: Options & { entry: Entry; lines: Lines }) {
  const { t } = useI18n();
  const { snapshot } = useApp();
  const [shown, show] = useState(false);
  const opening = useRef(false);
  useRefreshHold(shown);
  const { project: p, deadline: d } = entry;
  const area = snapshot.areas.find(a => a.id === p.area_id)!;
  const { stages } = area;
  const { colorLabel, subtitle } = projectFieldValues(area, p);
  const color = labelDecoration(colorLabel);
  const stage = stages.find(s => s.id === p.stage_id);
  const Icon = statuses[p.health];
  const health = t.health[p.health];
  const time = eventTime(d).slice(0, 5);
  const label = [p.name, d.label, time, health, !d.verified && t.unverified].filter(Boolean).join(", ");
  return <Popover open={shown} onOpenChange={show}>
    <PopoverTrigger className="calendar-event" style={{ borderLeftColor: color,
      backgroundColor: `color-mix(in srgb, ${color} 15%, var(--card))` }}
      data-event={d.id} data-verified={d.verified} data-done={p.health === "done"} data-selected={selected === d.id}
      aria-label={label} title={label}>
      <span><Icon size={13} data-health={p.health}/><span className="truncate">{p.name}</span>{time && lines < 3 && <time>{time}</time>}</span>
      {lines === 3 && <span className="detail-line"><span className="truncate">{stage?.name}</span></span>}
      {lines > 1 && <span className="detail-line">
        {lines === 3 && time ? <time>{time}</time> : <span className="truncate">{lines === 2 ? stage?.name : d.label}</span>}
        {p.tasks_done}/{p.tasks_total}
      </span>}
    </PopoverTrigger>
    <PopoverContent aria-label={label} className="event-info" onCloseAutoFocus={e => {
      if (opening.current) e.preventDefault();
      opening.current = false;
    }}>
      <strong>{p.name}</strong>
      {(subtitle || colorLabel) && <div className="flex flex-wrap items-center gap-2">
        {subtitle && <span>{subtitle}</span>}<ColorLabel name={colorLabel}/>
      </div>}
      <div><DeadlineText deadline={d}/></div>
      <div className="flex flex-wrap gap-2"><StagePill stages={stages} id={p.stage_id}/><Status health={p.health}/></div>
      <Progress project={p}/>
      <p>{t.nextStep(snapshot.tasks.find(t => t.id === p.next_task)?.title ?? t.noOpenTasks)}</p>
      <Button onClick={() => { opening.current = true; show(false); open(p.id); }}>{t.openProject}</Button>
    </PopoverContent>
  </Popover>;
}

export function DayItems({ items, height, day, selected, open }: Options & {
  items: DayItem[]; height: number; day: string;
}) {
  const { t, dates } = useI18n();
  const [expanded, expand] = useState(false);
  const opening = useRef(false);
  useRefreshHold(expanded);
  const capacity = Math.max(0, Math.floor(height / 24));
  const count = items.length <= capacity ? items.length : Math.max(0, Math.floor((height - 22) / 24));
  const lines: Lines = items.length * 60 <= height ? 3 : items.length * 42 <= height ? 2 : 1;
  const visible = items.slice(0, count);
  const hidden = items.length - count;
  const chosen = items.find(item => "deadline" in item && item.deadline.id === selected);
  if (chosen && count && !visible.includes(chosen)) visible[count - 1] = chosen;
  function render(item: DayItem, lines: Lines) {
    return "deadline" in item ?
      <EventButton key={item.deadline.id} entry={item} selected={selected} lines={lines}
        open={id => { opening.current = expanded; expand(false); open(id); }}/> :
      <span key={"task" + item.id} className="calendar-task" title={item.title}>
        <ListChecks size={13}/><span className={lines > 1 ? "" : "truncate"}>{item.title}</span>
      </span>;
  }
  return <>
    {visible.map(item => render(item, lines))}
    {count < items.length && <Popover open={expanded} onOpenChange={expand}>
      <PopoverTrigger className="more-events" data-selected={!!chosen && !count}
        aria-label={t.moreEventsLabel(dates.date(day), hidden)}>{t.moreEvents(hidden)}</PopoverTrigger>
      <PopoverContent onCloseAutoFocus={event => {
        if (opening.current) event.preventDefault();
        opening.current = false;
      }} className="full-day" aria-label={dates.date(day)}>
        <strong>{dates.date(day)}</strong>
        {items.map(item => render(item, 3))}
      </PopoverContent>
    </Popover>}
  </>;
}
