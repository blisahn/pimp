import type { Id, Project } from "@/lib/model";

export function ordered(projects: Project[], stage: Id) {
  return projects.filter(p => p.stage_id === stage).sort((a, b) => a.position - b.position);
}

// The core indexes the destination after removing the dragged project.
export function planMove(projects: Project[], id: Id, stage: Id, before?: Id) {
  const rest = projects.filter(p => p.id !== id);
  const destination = ordered(rest, stage);
  const index = before === undefined ? destination.length : destination.findIndex(p => p.id === before);
  const active = projects.find(p => p.id === id)!;
  destination.splice(index, 0, { ...active, stage_id: stage });
  const other = rest.filter(p => p.stage_id !== stage);
  return {
    action: { type: "move_project" as const, id, stage_id: stage, index },
    projects: [...other, ...destination.map((p, position) => ({ ...p, position }))],
  };
}
