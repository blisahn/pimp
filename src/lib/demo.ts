import type { Project, Snapshot } from "./model";

// Fictional snapshot for 4 January 2027, viewed from Istanbul.
const completed = "2026-12-21T08:00:00Z";
const shared = { task_id: 1, note: "" };
const cv = { task_id: 2, note: "" };
const base = {
  area_id: 1, stage_id: 2, notes: "", waiting: "", links: [],
};
const application = { label: "Başvuru", verified: true, passed: false };
const dateOnly = { ...application, time: null, zone: null, local: null };

const projects: Project[] = [
  {
    ...base, id: 1, position: 0, name: "Veri Bilimi", institution: "Lindenhöhe Üniversitesi", country: "Almanya",
    health: "late", days_left: -2, waiting: "Bölümden ek süre onayı",
    notes: "Niyet mektubunda araştırma projesine yer ver.",
    tasks_done: 1, tasks_total: 3, next_task: 1,
    tasks: [{ ...shared, note: "İngilizce ve onaylı kopya" }, { task_id: 3, note: "" }, cv],
    deadlines: [{ ...application, id: 1, date: "2027-01-02", time: "16:00:00", zone: "Europe/Berlin",
      local: "2027-01-02T18:00:00+03:00", days_left: -2, passed: true }],
    links: [{ id: 1, title: "Program sayfası", url: "https://example.org/data" }],
  },
  {
    ...base, id: 2, position: 1, name: "Etkileşim Tasarımı", institution: "Noorderlicht Akademisi", country: "Hollanda",
    health: "at_risk", days_left: 3, tasks_done: 1, tasks_total: 3, next_task: 4,
    tasks: [{ task_id: 4, note: "En fazla 12 sayfa" }, shared, cv],
    deadlines: [{ ...dateOnly, id: 2, date: "2027-01-07", days_left: 3, verified: false }],
  },
  {
    ...base, id: 3, position: 2, name: "Yapay Zekâ", institution: "Lindenhöhe Üniversitesi", country: "Almanya",
    health: "at_risk", days_left: 8, tasks_done: 1, tasks_total: 3, next_task: 1,
    tasks: [{ ...shared, note: "Ders içerikleri eklenmeli" }, { task_id: 5, note: "" }, cv],
    deadlines: [{ ...application, id: 3, date: "2027-01-12", days_left: 8, time: "17:00:00", zone: null, local: null },
      { ...dateOnly, id: 4, date: "2027-01-15", days_left: 11, label: "Referans" }],
  },
  {
    ...base, id: 4, position: 3, name: "Kentsel Tasarım", institution: "Vallechiara Üniversitesi", country: "İtalya",
    health: "at_risk", days_left: 14, tasks_done: 1, tasks_total: 2, next_task: 6,
    tasks: [{ task_id: 6, note: "" }, cv],
    deadlines: [{ ...dateOnly, id: 5, date: "2027-01-18", days_left: 14 }],
  },
  {
    ...base, id: 5, stage_id: 1, position: 0, name: "Bilişsel Bilimler", institution: "Norrvik Enstitüsü", country: "İsveç",
    health: "on_track", days_left: 21, tasks_done: 1, tasks_total: 2, next_task: 1, tasks: [shared, cv],
    deadlines: [{ ...dateOnly, id: 6, date: "2027-01-25", days_left: 21 }],
  },
  {
    ...base, id: 6, stage_id: 1, position: 1, name: "Dijital Medya", institution: "Zilverdam Üniversitesi", country: "Hollanda",
    health: "on_track", days_left: null, tasks_done: 0, tasks_total: 1, next_task: 7,
    tasks: [{ task_id: 7, note: "" }], deadlines: [],
  },
  {
    ...base, id: 7, stage_id: 3, position: 0, name: "Çevre Mühendisliği", institution: "Söderlund Üniversitesi", country: "İsveç",
    health: "done", days_left: -10, tasks_done: 1, tasks_total: 1, next_task: null, tasks: [cv],
    deadlines: [{ ...dateOnly, id: 7, date: "2026-12-25", days_left: -10, passed: true }],
  },
  {
    ...base, id: 8, stage_id: 4, position: 0, name: "Mimarlık", institution: "Monteverde Akademisi", country: "İtalya",
    health: "done", days_left: -6, tasks_done: 1, tasks_total: 1, next_task: null, tasks: [cv],
    deadlines: [{ ...dateOnly, id: 8, date: "2026-12-29", days_left: -6, passed: true }],
  },
];

const task = { notes: "", due: null, done_at: null, priority: "normal" } as const;
export const demo: Snapshot = {
  today: "2027-01-04",
  areas: [{ id: 1, name: "Yüksek Lisans", stages: [
    { id: 1, name: "Araştırılıyor", closed: false }, { id: 2, name: "Hazırlanıyor", closed: false },
    { id: 3, name: "Gönderildi", closed: true }, { id: 4, name: "Sonuçlandı", closed: true },
  ] }],
  projects,
  tasks: [
    { ...task, id: 1, title: "Transkripti talep et", priority: "high", due: "2027-01-04", project_ids: [1, 2, 3, 5] },
    { ...task, id: 2, title: "Özgeçmişi güncelle", done_at: completed, project_ids: [1, 2, 3, 4, 5, 7, 8] },
    { ...task, id: 3, title: "Niyet mektubunu tamamla", project_ids: [1] },
    { ...task, id: 4, title: "Portfolyoyu yükle", priority: "high", due: "2027-01-03", project_ids: [2] },
    { ...task, id: 5, title: "Referans mektubunu hatırlat", due: "2027-01-10", project_ids: [3] },
    { ...task, id: 6, title: "Tasarım dosyasını hazırla", project_ids: [4] },
    { ...task, id: 7, title: "Dil koşullarını incele", project_ids: [6] },
  ],
  focus: [4, 1, 3, 5, 6],
};
