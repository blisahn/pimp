import type { Deadline, Project, Task } from "@/lib/model";
import { deadlineDay } from "@/lib/deadlines";

export type Entry = { project: Project; deadline: Deadline };
export type DayItem = Entry | Task;

export function eventTime(d: Deadline) {
  return d.local?.slice(11, 19) ?? d.time ?? "";
}

function compareInstants(a: string, b: string) {
  // RFC 3339 instants can carry more precision than JavaScript's millisecond dates.
  const subsecond = /\.\d+/;
  const fraction = (value: string) => Number(value.match(subsecond)?.[0] ?? "0");
  return Date.parse(a.replace(subsecond, "")) - Date.parse(b.replace(subsecond, "")) || fraction(a) - fraction(b);
}

export function deadlines(projects: Project[]) {
  const entries = projects.flatMap(project => project.deadlines.map(deadline => ({ project, deadline })));
  return entries.sort(({ deadline: a }, { deadline: b }) =>
    deadlineDay(a).localeCompare(deadlineDay(b)) ||
    Number(!a.local) - Number(!b.local) ||
    (a.local && b.local ? compareInstants(a.local, b.local) : 0) ||
    a.id - b.id);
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
