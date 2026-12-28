import type { Change, Project, Snapshot } from "./model";
import { areaStages } from "./areas";
import { tr } from "./i18n/tr";

// Fictional snapshot for 4 January 2027, viewed from Istanbul.
const completed = "2026-12-21T08:00:00Z";
const shared = { task_id: 1, note: "" };
const cv = { task_id: 2, note: "" };
const base = {
  area_id: 1, stage_id: 2, completion_stage: null, notes: "", waiting: "", links: [],
};
const application = { label: "Başvuru", verified: true, passed: false };
const dateOnly = { ...application, time: null, zone: null, local: null };

const projects: Project[] = [
  {
    ...base, id: 1, position: 0, name: "Veri Bilimi", values: [{ field_id: 1, value: "Lindenhöhe Üniversitesi" }, { field_id: 2, value: "Almanya" }],
    health: "late", days_left: -2, waiting: "Bölümden ek süre onayı",
    notes: "Niyet mektubunda araştırma projesine yer ver.",
    tasks_done: 1, tasks_total: 3, next_task: 1,
    tasks: [{ ...shared, note: "İngilizce ve onaylı kopya" }, { task_id: 3, note: "" }, cv],
    deadlines: [{ ...application, id: 1, date: "2027-01-02", time: "16:00:00", zone: "Europe/Berlin",
      local: "2027-01-02T18:00:00+03:00", days_left: -2, passed: true }],
    links: [{ id: 1, title: "Program sayfası", url: "https://example.org/data" }],
  },
  {
    ...base, id: 2, position: 1, name: "Etkileşim Tasarımı", values: [{ field_id: 1, value: "Noorderlicht Akademisi" }, { field_id: 2, value: "Hollanda" }],
    health: "at_risk", days_left: 3, tasks_done: 1, tasks_total: 3, next_task: 4,
    tasks: [{ task_id: 4, note: "En fazla 12 sayfa" }, shared, cv],
    deadlines: [{ ...dateOnly, id: 2, date: "2027-01-07", days_left: 3, verified: false }],
  },
  {
    ...base, id: 3, position: 2, name: "Yapay Zekâ", values: [{ field_id: 1, value: "Lindenhöhe Üniversitesi" }, { field_id: 2, value: "Almanya" }],
    health: "at_risk", days_left: 8, tasks_done: 1, tasks_total: 3, next_task: 1,
    tasks: [{ ...shared, note: "Ders içerikleri eklenmeli" }, { task_id: 5, note: "" }, cv],
    deadlines: [{ ...application, id: 3, date: "2027-01-12", days_left: 8, time: "17:00:00", zone: null, local: null },
      { ...dateOnly, id: 4, date: "2027-01-15", days_left: 11, label: "Referans" }],
  },
  {
    ...base, id: 4, position: 3, name: "Kentsel Tasarım", values: [{ field_id: 1, value: "Vallechiara Üniversitesi" }, { field_id: 2, value: "İtalya" }],
    health: "at_risk", days_left: 14, tasks_done: 1, tasks_total: 2, next_task: 6,
    tasks: [{ task_id: 6, note: "" }, cv],
    deadlines: [{ ...dateOnly, id: 5, date: "2027-01-18", days_left: 14 }],
  },
  {
    ...base, id: 5, stage_id: 1, position: 0, name: "Bilişsel Bilimler", values: [{ field_id: 1, value: "Norrvik Enstitüsü" }, { field_id: 2, value: "İsveç" }],
    health: "on_track", days_left: 21, tasks_done: 1, tasks_total: 2, next_task: 1, tasks: [shared, cv],
    deadlines: [{ ...dateOnly, id: 6, date: "2027-01-25", days_left: 21 }],
  },
  {
    ...base, id: 6, stage_id: 1, position: 1, name: "Dijital Medya", values: [{ field_id: 1, value: "Zilverdam Üniversitesi" }, { field_id: 2, value: "Hollanda" }],
    health: "on_track", days_left: null, tasks_done: 0, tasks_total: 1, next_task: 7,
    tasks: [{ task_id: 7, note: "" }], deadlines: [],
  },
  {
    ...base, id: 7, stage_id: 3, position: 0, name: "Çevre Mühendisliği", values: [{ field_id: 1, value: "Söderlund Üniversitesi" }, { field_id: 2, value: "İsveç" }],
    health: "done", days_left: -10, tasks_done: 1, tasks_total: 1, next_task: null, tasks: [cv],
    deadlines: [{ ...dateOnly, id: 7, date: "2026-12-25", days_left: -10, passed: true }],
  },
  {
    ...base, id: 8, stage_id: 4, position: 0, name: "Mimarlık", values: [{ field_id: 1, value: "Monteverde Akademisi" }, { field_id: 2, value: "İtalya" }],
    health: "done", days_left: -6, tasks_done: 1, tasks_total: 1, next_task: null, tasks: [cv],
    deadlines: [{ ...dateOnly, id: 8, date: "2026-12-29", days_left: -6, passed: true }],
  },
];

const task = { starred: false, overdue: false, notes: "", due: null, done_at: null, priority: "normal" } as const;
export const demo: Snapshot = {
  data_version: 1,
  local_date: "2027-01-04",
  areas: [{ id: 1, name: "Yüksek Lisans", stages: areaStages(tr, true).map((stage, index) => ({
    ...stage, id: index + 1,
  })), fields: [{ id: 1, name: "Üniversite", colored: false }, { id: 2, name: "Ülke", colored: true }] }],
  projects,
  tasks: [
    { ...task, id: 1, title: "Transkripti talep et", priority: "high", due: "2027-01-04", project_ids: [1, 2, 3, 5] },
    { ...task, id: 2, title: "Özgeçmişi güncelle", done_at: completed, project_ids: [1, 2, 3, 4, 5, 7, 8] },
    { ...task, id: 3, title: "Niyet mektubunu tamamla", project_ids: [1] },
    { ...task, overdue: true, id: 4, title: "Portfolyoyu yükle", priority: "high", due: "2027-01-03", project_ids: [2] },
    { ...task, id: 5, title: "Referans mektubunu hatırlat", due: "2027-01-10", project_ids: [3] },
    { ...task, id: 6, title: "Tasarım dosyasını hazırla", project_ids: [4] },
    { ...task, id: 7, title: "Dil koşullarını incele", project_ids: [6] },
  ],
  next_deadline: { project_id: 2, deadline_id: 2 },
  done_today: [],
  done_by_day: [0, 0, 0, 0, 0, 0, 0],
  today: { starred: [], overdue: [4], due_today: [1], upcoming: [3, 5, 6, 7] },
  starred_done_today: 0,
};

export const demoHistory: Change[] = [
  {
    id: 4,
    at: "2027-01-04T09:15:00Z",
    agent: "Codex",
    item: "task",
    item_id: 1,
    title: "Transkripti talep et",
    projects: ["Veri Bilimi", "Etkileşim Tasarımı", "Yapay Zekâ", "Bilişsel Bilimler"],
    created: false,
    fields: [
      { field: "priority", name: null, old: "normal", new: "high" },
      { field: "project", name: "Yapay Zekâ", old: "", new: "Ders içerikleri eklenmeli" },
    ],
    undone: false,
    can_undo: true,
  },
  {
    id: 3,
    at: "2027-01-03T11:30:00Z",
    agent: "Claude Code",
    item: "deadline",
    item_id: 4,
    title: "Referans",
    projects: ["Yapay Zekâ"],
    created: true,
    fields: [
      { field: "label", name: null, old: null, new: "Referans" },
      { field: "date", name: null, old: null, new: "2027-01-15" },
      { field: "verified", name: null, old: null, new: false },
    ],
    undone: false,
    can_undo: true,
  },
  {
    id: 2,
    at: "2027-01-03T08:40:00Z",
    agent: "ChatGPT",
    item: "project",
    item_id: 1,
    title: "Veri Bilimi",
    projects: [],
    created: false,
    fields: [
      { field: "notes", name: null, old: "", new: "Niyet mektubunda araştırma projesine yer ver." },
    ],
    undone: false,
    can_undo: false,
  },
  {
    id: 1,
    at: "2027-01-02T13:20:00Z",
    agent: "Codex",
    item: "link",
    item_id: 1,
    title: "Program sayfası",
    projects: ["Veri Bilimi"],
    created: false,
    fields: [
      { field: "url", name: null, old: "https://example.org", new: "https://example.org/data" },
    ],
    undone: true,
    can_undo: false,
  },
];
