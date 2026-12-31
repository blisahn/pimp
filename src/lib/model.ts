// Mirrors core/src/model.rs. Derived values are computed in Rust; never recompute them here.

export type Id = number;
/** YYYY-MM-DD */
export type DateString = string;
/** HH:MM:SS */
export type TimeString = string;

export type Health = "late" | "at_risk" | "on_track" | "done";
export type Priority = "high" | "normal" | "low";

export interface Snapshot {
  data_version: number;
  local_date: DateString;
  areas: Area[];
  /** Most urgent first. */
  projects: Project[];
  tasks: Task[];
  today: { starred: Id[]; overdue: Id[]; due_today: Id[]; upcoming: Id[] };
  starred_done_today: number;
  next_deadline: NextDeadline | null;
  done_today: Id[];
  done_by_day: [number, number, number, number, number, number, number];
}

export interface NextDeadline {
  project_id: Id;
  deadline_id: Id;
}

export interface Area {
  id: Id;
  name: string;
  stages: Stage[];
  fields: Field[];
}

export interface Stage {
  id: Id;
  name: string;
  closed: boolean;
}

export interface Field {
  id: Id;
  name: string;
  colored: boolean;
}

export interface FieldValue {
  field_id: Id;
  value: string;
}

export interface Project {
  id: Id;
  area_id: Id;
  stage_id: Id;
  position: number;
  name: string;
  values: FieldValue[];
  notes: string;
  waiting: string;
  deadlines: Deadline[];
  links: Link[];
  tasks: { task_id: Id; note: string }[];
  health: Health;
  tasks_done: number;
  tasks_total: number;
  next_task: Id | null;
  completion_stage: Id | null;
  days_left: number | null;
}

export interface Deadline {
  id: Id;
  label: string;
  date: DateString;
  time: TimeString | null;
  /** IANA name, e.g. Asia/Taipei */
  zone: string | null;
  verified: boolean;
  /** RFC 3339 in the user's zone; only when both time and zone are known. */
  local: string | null;
  days_left: number;
  passed: boolean;
}

export interface Link {
  id: Id;
  title: string;
  url: string;
}

export interface Task {
  id: Id;
  title: string;
  notes: string;
  priority: Priority;
  due: DateString | null;
  done_at: string | null;
  starred: boolean;
  overdue: boolean;
  project_ids: Id[];
}

export type Action =
  | { type: "create_area"; name: string; stages: { name: string; closed: boolean }[] }
  | { type: "rename_area"; id: Id; name: string }
  | { type: "delete_area"; id: Id }
  | { type: "save_stage"; id: Id | null; area_id: Id; name: string; closed: boolean }
  | { type: "reorder_stages"; area_id: Id; stage_ids: Id[] }
  | { type: "delete_stage"; id: Id }
  | { type: "save_field"; id: Id | null; area_id: Id; name: string; colored: boolean }
  | { type: "reorder_fields"; area_id: Id; field_ids: Id[] }
  | { type: "delete_field"; id: Id }
  | ({ type: "save_project"; id: Id | null } & ProjectFields)
  | { type: "move_project"; id: Id; stage_id: Id; index: number }
  | { type: "delete_project"; id: Id }
  | ({ type: "save_task"; id: Id | null } & TaskFields)
  | { type: "undo_delete"; token: Id }
  | { type: "undo_change"; id: Id }
  | { type: "set_task_starred"; id: Id; starred: boolean }
  | { type: "set_task_done"; id: Id; done: boolean }
  | { type: "delete_task"; id: Id }
  | ({ type: "save_deadline"; id: Id | null; project_id: Id } & DeadlineFields)
  | { type: "delete_deadline"; id: Id }
  | { type: "save_link"; id: Id | null; project_id: Id; title: string; url: string }
  | { type: "delete_link"; id: Id }
  | ({ type: "save_memory"; id: Id | null } & MemoryFields)
  | { type: "set_memory_enabled"; id: Id; enabled: boolean }
  | { type: "delete_memory"; id: Id };

export type ProjectFields = Pick<
  Project,
  "area_id" | "stage_id" | "name" | "values" | "notes" | "waiting"
>;
export type TaskFields = Pick<Task, "title" | "notes" | "priority" | "due"> & {
  projects: { project_id: Id; note: string }[];
};
export type DeadlineFields = Pick<Deadline, "label" | "date" | "time" | "zone" | "verified">;

export interface Memory extends MemoryFields {
  id: Id;
  enabled: boolean;
}

export interface MemoryFields {
  project_id: Id | null;
  kind: "note" | "decision";
  text: string;
  reason: string | null;
  decided_on: DateString | null;
}

export interface ApiError {
  code: "duplicate_name" | "not_found" | "invalid" | "memory_too_long" | "memory_list_full" | "stage_not_empty" | "last_stage" | "storage" | "backup" | "chat_busy" | "busy" | "changed_since" | "stale";
  message: string;
}

export interface BackupStatus {
  backups: { day: DateString; size: number }[];
  last_failure: boolean;
}

export type HistoryItem = "area" | "project" | "task" | "deadline" | "link";
export type ChangeValue = string | number | boolean | null;

export interface FieldChange {
  field: string;
  name: string | null;
  old: ChangeValue;
  new: ChangeValue;
}

export interface Change {
  id: Id;
  at: string;
  agent: string;
  item: HistoryItem;
  item_id: Id;
  title: string;
  projects: string[];
  created: boolean;
  fields: FieldChange[];
  undone: boolean;
  can_undo: boolean;
}
