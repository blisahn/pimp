import { useI18n } from "@/lib/i18n";
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { motion } from "motion/react";
import { Button } from "@/components/ui/button";
import { labelDecoration } from "@/components/common";
import { useApp } from "@/lib/state";
import type { Id, Project } from "@/lib/model";
import { projectFieldValues } from "@/lib/fields";
import { deadlineDay } from "@/lib/deadlines";
import { deadlines, eventTime, monthDays, shift, type DayItem } from "./events";
import { DayItems } from "./DayItems";

export function Calendar({ projects, open, panelOpen }: { panelOpen: boolean; projects: Project[]; open: (id: Id) => void }) {
  const { t, dates } = useI18n();
  const { snapshot: { local_date: today, tasks, areas } } = useApp();
  const [cursor, setCursor] = useState(today);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [direction, setDirection] = useState(0);
  const [selected, select] = useState<Id>();
  const grid = useRef<HTMLDivElement>(null);
  const focusEvent = useRef(false);
  const focusDay = useRef(false);
  const [height, setHeight] = useState(540);
  const days = monthDays(month);
  const weeks = days.length / 7;
  const title = dates.month(month + "-01");
  const entries = deadlines(projects);
  const upcoming = entries.filter(e => !e.deadline.passed);
  const byDay = new Map<string, DayItem[]>();
  function add(day: string, item: DayItem) {
    const items = byDay.get(day) ?? [];
    items.push(item);
    byDay.set(day, items);
  }
  entries.forEach(item => add(deadlineDay(item.deadline), item));
  const ids = new Set(projects.map(p => p.id));
  tasks.forEach(t => {
    if (!t.done_at && t.due && t.project_ids.some(id => ids.has(id))) add(t.due, t);
  });

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry?.contentRect.height) setHeight(entry.contentRect.height);
    });
    observer.observe(grid.current!);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (focusDay.current) grid.current?.querySelector<HTMLButtonElement>('[data-day="' + cursor + '"]')?.focus();
    if (focusEvent.current) {
      grid.current?.querySelector<HTMLButtonElement>('[data-selected=true]')?.focus();
      focusEvent.current = false;
    }
    focusDay.current = false;
  });
  function go(date: string, id?: Id) {
    focusEvent.current = id !== undefined;
    const target = date.slice(0, 7);
    setDirection(target > month ? 1 : -1);
    setMonth(target);
    setCursor(date);
    select(id);
  }
  function navigate(e: KeyboardEvent, day: string, index: number) {
    if (!e.currentTarget.contains(e.target as Node)) return;
    const offsets: Record<string, number> = {
      ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -(index % 7), End: 6 - index % 7,
    };
    const months = e.key === "PageDown" ? 1 : e.key === "PageUp" ? -1 : 0;
    if (!months && offsets[e.key] === undefined) return;
    e.preventDefault();
    focusDay.current = true;
    go(shift(day, offsets[e.key] ?? 0, months));
  }

  return <div className="calendar-layout">
    <section className="month">
      <header className="flex items-center gap-2">
        <h2 aria-live="polite" className="mr-auto">{title}</h2>
        <Button variant="outline" onClick={() => go(today)}>{t.today}</Button>
        <Button variant="outline" size="icon" aria-label={t.previousMonth} onClick={() => go(shift(month + "-01", 0, -1))}><ChevronLeft/></Button>
        <Button variant="outline" size="icon" aria-label={t.nextMonth} onClick={() => go(shift(month + "-01", 0, 1))}><ChevronRight/></Button>
      </header>
      <div className="month-grid" role="grid" ref={grid} aria-label={title}>
        <div role="row" className="weekdays">{days.slice(0, 7).map(day => <span role="columnheader" key={day}>{dates.weekday(day)}</span>)}</div>
        <motion.div role="rowgroup" className="weeks" key={month} initial={{ x: direction * 22, opacity: 0 }}
          animate={{ x: 0, opacity: 1 }}>
          {Array.from({ length: weeks }, (_, w) => <div role="row" key={w}>
            {days.slice(w * 7, w * 7 + 7).map((day, i) => {
              const items = byDay.get(day) ?? [];
              return <div key={day} role="gridcell" aria-label={dates.date(day)} data-outside={!day.startsWith(month)}
                aria-current={day === today ? "date" : undefined} onKeyDown={e => navigate(e, day, i)}>
                <button data-day={day} tabIndex={day === cursor ? 0 : -1}
                  aria-label={t.calendarDay(dates.date(day), items.length)}
                  onClick={e => {
                    setCursor(day);
                    e.currentTarget.parentElement?.querySelector<HTMLButtonElement>("button:not([data-day])")?.focus();
                  }}>{Number(day.slice(8))}</button>
                <DayItems day={day} items={items} selected={selected} open={open} height={(height - 31) / weeks - 32}/>
              </div>;
            })}
          </div>)}
        </motion.div>
      </div>
    </section>
    {!panelOpen && <aside className="panel upcoming" aria-label={t.upcomingDates}>
      <h2>{t.upcomingDates}</h2>
      {!upcoming.length && <p>{t.noUpcomingDeadlinePeriod}</p>}
      {upcoming.map(({ project: p, deadline: d }) => <button key={d.id} aria-pressed={selected === d.id}
        onClick={() => {
          if (selected === d.id && month === deadlineDay(d).slice(0, 7)) {
            grid.current?.querySelector<HTMLButtonElement>('[data-selected=true]')?.focus();
          } else go(deadlineDay(d), d.id);
        }} style={{ borderLeftColor: labelDecoration(projectFieldValues(areas.find(a => a.id === p.area_id)!, p).colorLabel) }}>
        <strong>{p.name}</strong><span>{d.label}</span>
        <span>{dates.date(deadlineDay(d))} {eventTime(d).slice(0, 5)} · {d.days_left ? t.daysLeft(d.days_left) : t.today}</span>
      </button>)}
    </aside>}
  </div>;
}
