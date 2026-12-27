import type { Deadline } from "./model";

export function deadlineDay(deadline: Deadline) {
  return (deadline.local ?? deadline.date).slice(0, 10);
}
