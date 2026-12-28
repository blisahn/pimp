import type { Messages } from "./i18n/tr";
import type { Change, ChangeValue, FieldChange, Id, Snapshot } from "./model";

export function formatTimeValue(time: string): string {
  return time.endsWith(":00") ? time.slice(0, 5) : time;
}

export function localDay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function fieldLabel(field: string, name: string | null, t: Messages): string {
  switch (field) {
    case "stages": return t.stages;
    case "fields": return t.fields;
    case "stage":
    case "stage_id":
      return t.stage;
    case "value":
      return name ?? t.field;
    case "project":
      return name ? t.projectLinkField(name) : t.project;
    case "notes":
      return t.notes;
    case "waiting":
      return t.expectedReply;
    case "name":
      return t.projectName;
    case "title":
    case "label":
      return t.title;
    case "priority":
      return t.priority;
    case "due":
      return t.dueDate;
    case "date":
      return t.date;
    case "time":
      return t.time;
    case "zone":
      return t.zone;
    case "verified":
      return t.dateVerified;
    case "starred":
      return t.starredField;
    case "done":
      return t.completedField;
    case "url":
      return t.address;
    default:
      return name ?? field;
  }
}

export function formatFieldValue(
  field: string,
  value: ChangeValue,
  t: Messages,
  dates: { date: (d: string) => string },
): string {
  if (field === "done") return value ? t.yes : t.no;
  if (field === "starred" || field === "verified") return value ? t.yes : t.no;
  if (value === null || value === "") return t.emptyValue;
  if (field === "priority" && (value === "high" || value === "normal" || value === "low")) {
    return t.priorities[value];
  }
  if ((field === "due" || field === "date") && typeof value === "string") {
    return dates.date(value);
  }
  if (field === "time" && typeof value === "string") {
    return formatTimeValue(value);
  }
  return String(value);
}

export function visibleFields(change: Change): FieldChange[] {
  if (!change.created) return change.fields;
  return change.fields.filter(fc => {
    if (fc.new === null || fc.new === "") return false;
    if (fc.field === "priority" && fc.new === "normal") return false;
    if (fc.field === "starred" && fc.new === false) return false;
    if (fc.field === "verified" && fc.new === false) return false;
    if (fc.field === "done" && !fc.new) return false;
    if (
      ((fc.field === "name" && (change.item === "project" || change.item === "area"))
        || (fc.field === "title" && (change.item === "task" || change.item === "link"))
        || (fc.field === "label" && change.item === "deadline"))
      && fc.new === change.title
    ) {
      return false;
    }
    return true;
  });
}

export function targetProjectId(change: Change, snapshot: Snapshot): Id | undefined {
  switch (change.item) {
    case "project":
      return snapshot.projects.find(p => p.id === change.item_id)?.id;
    case "task": {
      const task = snapshot.tasks.find(t => t.id === change.item_id);
      const first = task?.project_ids[0];
      return first !== undefined ? snapshot.projects.find(p => p.id === first)?.id : undefined;
    }
    case "deadline":
      return snapshot.projects.find(p => p.deadlines.some(d => d.id === change.item_id))?.id;
    case "link":
      return snapshot.projects.find(p => p.links.some(l => l.id === change.item_id))?.id;
  }
}
