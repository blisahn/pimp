import type { Deadline, Project, Task } from "@/lib/model";

export type Entry = { project: Project; deadline: Deadline };
export type DayItem = Entry | Task;

export function eventDay(d: Deadline) {
  return (d.local ?? d.date).slice(0, 10);
}

export function eventTime(d: Deadline) {
  return d.local?.slice(11, 19) ?? d.time ?? "";
}

export function deadlines(projects: Project[]) {
  const entries = projects.flatMap(project => project.deadlines.map(deadline => ({ project, deadline })));
  return entries.sort(({ deadline: a }, { deadline: b }) =>
    eventDay(a).localeCompare(eventDay(b)) || eventTime(a).localeCompare(eventTime(b)));
}

export function shift(day: string, days: number, months = 0) {
  const date = new Date(day);
  if (months) {
    const target = date.getUTCMonth() + months;
    const last = new Date(Date.UTC(date.getUTCFullYear(), target + 1, 0)).getUTCDate();
    date.setUTCMonth(target, Math.min(date.getUTCDate(), last));
  }
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function monthDays(month: string) {
  const first = month + "-01";
  const start = shift(first, -((new Date(first).getUTCDay() + 6) % 7));
  const end = shift(first, 0, 1);
  const days: string[] = [];
  while (!days.length || shift(start, days.length) < end || days.length % 7) {
    days.push(shift(start, days.length));
  }
  return days;
}
