import { readFileSync } from "node:fs";
import { ordered, planMove } from "./screens/board/moves";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import App from "./App";
import { readSettings } from "./lib/settings";
import { loadApi, type Api } from "./lib/api";
import { demoChat } from "./lib/demo-chat";
import { demo, demoHistory } from "./lib/demo";
import type { Change, Snapshot } from "./lib/model";

vi.mock("./lib/api", () => ({ loadApi: vi.fn() }));

const emptyGroups = { starred: [], overdue: [], due_today: [], upcoming: [] };
const apply = vi.fn<Api["apply"]>();
const snapshot = vi.fn<Api["snapshot"]>();
const memories = vi.fn<Api["memories"]>();
const backupStatus = vi.fn<Api["backupStatus"]>();
const restoreBackup = vi.fn<Api["restoreBackup"]>();
const history = vi.fn<Api["history"]>();
const dataVersion = vi.fn<Api["dataVersion"]>();

beforeEach(() => {
  vi.stubGlobal("scrollTo", vi.fn());
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.hasPointerCapture = () => false;
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(navigator, "language", "get").mockReturnValue("tr-TR");
  vi.stubGlobal("matchMedia", () => ({ matches: false, addListener() {}, addEventListener() {}, removeEventListener() {} }));
  apply.mockReset().mockResolvedValue(null);
  memories.mockReset().mockResolvedValue([]);
  snapshot.mockReset().mockResolvedValue(demo);
  backupStatus.mockReset().mockResolvedValue({ backups: [], last_failure: false });
  restoreBackup.mockReset().mockResolvedValue(undefined);
  history.mockReset().mockResolvedValue([]);
  dataVersion.mockReset().mockResolvedValue(1);
  vi.mocked(loadApi).mockResolvedValue({ ...demoChat(), apply, memories, snapshot, backupStatus, restoreBackup, history, dataVersion });
});
afterEach(() => {
  localStorage.removeItem("pimp.settings");
  document.documentElement.classList.remove("dark", "black");
  delete document.documentElement.dataset.accent;
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function home() {
  const user = userEvent.setup();
  render(<App/>);
  await screen.findByRole("heading", { name: "Bugün", level: 1 });
  return user;
}

async function projectPage() {
  const user = await home();
  await user.click(screen.getByRole("button", { name: "Projeler" }));
  return user;
}

const areaButton = (name: string) =>
  within(screen.getByRole("navigation", { name: "Alanlar" })).getByRole("button", { name });

async function pickArea(user: ReturnType<typeof userEvent.setup>, name: string | RegExp) {
  await user.click(within(screen.getByRole("heading", { level: 1 })).getByRole("button"));
  await user.click(screen.getByRole("menuitemradio", { name }));
}

async function detail(name = "Veri Bilimi") {
  const user = await projectPage();
  await user.click(within(screen.getByRole("list", { name: "Projeler" })).getByText(name));
  await screen.findByRole("heading", { name });
  return user;
}

test("health and area filters preserve the core order", async () => {
  const first = demo.areas[0]!;
  snapshot.mockResolvedValue({
    ...demo, areas: [first, { id: 2, name: "İkinci alan", fields: [], stages: [{ id: 5, name: "İlk", closed: false }] }],
    projects: demo.projects.map(p => p.id === 3 ? { ...p, area_id: 2, stage_id: 5, values: [] } : p),
  });
  localStorage.setItem("pimp.settings", '{"area":"all"}');
  const user = await projectPage();
  const projects = within(screen.getByRole("list", { name: "Projeler" }));
  await user.click(screen.getByRole("button", { name: /^Riskli 3/ }));
  expect(projects.queryByText("Veri Bilimi")).toBeNull();
  expect(projects.getAllByText("Ülke")).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: /, Riskli$/ }).map(el => el.getAttribute("aria-label")?.split(",")[0]))
    .toEqual(["Etkileşim Tasarımı", "Kentsel Tasarım", "Yapay Zekâ"]);
  await user.click(screen.getByRole("button", { name: "İkinci alan" }));
  expect(projects.queryByText("Etkileşim Tasarımı")).toBeNull();
  expect(projects.getByText("Yapay Zekâ")).toBeTruthy();
  expect(projects.queryByText("Ülke")).toBeNull();
  expect(projects.getAllByRole("listitem")).toHaveLength(1);
  expect(projects.getByText("1/3")).toBeTruthy();
  expect(projects.getByRole("button", { name: "Yapay Zekâ aşaması: İlk" })).toBeTruthy();
  expect(projects.getByRole("button", { name: "Yapay Zekâ, Riskli" })).toBeTruthy();
  expect(projects.getByText("8 gün kaldı")).toBeTruthy();
  expect(projects.getByText("Transkripti talep et")).toBeTruthy();
});

test("ticking a focus task sends its id and reloads the snapshot", async () => {
  const user = await home();
  expect(screen.queryByLabelText("Alana göre filtrele")).toBeNull();
  expect(screen.getByRole("tab", { name: "Bugün 2", selected: true })).toBeTruthy();
  expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  await user.click(screen.getByRole("tab", { name: "Yaklaşan 4" }));
  expect(screen.getAllByRole("checkbox")).toHaveLength(4);
  await user.click(screen.getByRole("tab", { name: "Bugün 2" }));
  snapshot.mockResolvedValue({ ...demo, today: { ...demo.today, overdue: [] } });
  await user.click(screen.getByRole("checkbox", { name: "Portfolyoyu yükle" }));
  expect(apply).toHaveBeenCalledWith({ type: "set_task_done", id: 4, done: true });
  expect(snapshot).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("checkbox", { name: "Portfolyoyu yükle" })).toBeNull();
});

test("missing time and zone are explicit", async () => {
  await detail("Yapay Zekâ");
  expect(screen.getByText(/saat belirtilmemiş/)).toBeTruthy();
  expect(screen.getAllByText(/saat dilimi belirtilmemiş/)).toHaveLength(2);
});

test("the deadline picker starts empty and supports keyboard selection and dismissal", async () => {
  const user = await detail();
  await user.click(screen.getByRole("button", { name: "Son tarih ekle" }));
  const trigger = screen.getByRole("button", { name: "Tarih Tarih seç" });
  expect(screen.getByPlaceholderText("SS:DD")).toHaveProperty("value", "");
  await user.type(screen.getByLabelText("Başlık"), "Kayıt");
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  expect(screen.getByRole("alert").textContent).toBe("Bir tarih seçin.");
  expect(apply).not.toHaveBeenCalled();

  await user.click(trigger);
  const grid = screen.getByRole("grid", { name: "Ocak 2027" });
  expect(within(grid).getAllByRole("columnheader")[0]?.getAttribute("aria-label")).toBe("Pazartesi");
  expect(document.activeElement).toBe(within(grid).getByRole("button", { name: "4 Ocak 2027 Pazartesi" }));
  await user.keyboard("{ArrowRight}{End}{ArrowDown}{ArrowLeft}{Home}{ArrowUp}");
  expect(document.activeElement?.getAttribute("aria-label")).toBe("4 Ocak 2027 Pazartesi");
  await user.keyboard("{PageDown}");
  expect(document.activeElement?.getAttribute("aria-label")).toBe("4 Şubat 2027 Perşembe");
  await user.keyboard("{PageUp}{ArrowDown}{ArrowDown}{Escape}");
  expect(screen.queryByRole("grid")).toBeNull();
  expect(document.activeElement).toBe(trigger);

  await user.keyboard("{Enter}{ArrowDown}{ArrowDown}{Enter}");
  expect(trigger.textContent).toBe("18 Oca 2027");
  expect(screen.queryByRole("grid")).toBeNull();
  await user.type(screen.getByLabelText("Saat"), "09:45");
  await user.click(screen.getByRole("checkbox", { name: "Tarih doğrulandı" }));
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenCalledWith({
    type: "save_deadline", project_id: 1, id: null, label: "Kayıt", date: "2027-01-18",
    time: "09:45:00", zone: null, verified: true,
  });
});

test("the optional task date clamps month navigation and can be cleared", async () => {
  snapshot.mockResolvedValue({
    ...demo, tasks: demo.tasks.map(t => t.id === 1 ? { ...t, due: "2028-01-31" } : t),
  });
  const user = await detail();
  await user.click(screen.getByRole("button", { name: "Transkripti talep et kaydını düzenle" }));
  const trigger = screen.getByRole("button", { name: "Bitiş tarihi 31 Oca 2028" });
  await user.click(trigger);
  expect(screen.getByRole("gridcell", { selected: true }).textContent).toBe("31");
  await user.keyboard("{PageDown}{Enter}");
  expect(trigger.textContent).toBe("29 Şub 2028");
  await user.click(screen.getByRole("button", { name: "Bitiş tarihi alanını temizle" }));
  expect(trigger.textContent).toBe("Tarih seç");
  expect(document.activeElement).toBe(trigger);
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ type: "save_task", id: 1, due: null }), demo.data_version);
});

test("deadline forms validate time and zone before saving", async () => {
  const user = await detail();
  await user.click(screen.getByRole("button", { name: "Başvuru kaydını düzenle" }));
  const time = screen.getByLabelText("Saat");
  const zone = screen.getByLabelText("Saat dilimi");
  const save = screen.getByRole("button", { name: "Kaydet" });
  await user.clear(time);
  await user.type(time, "24:00");
  await user.clear(zone);
  await user.type(zone, "Europe/Nowhere");
  await user.click(save);
  expect(screen.getByText("Saati 24 saat biçiminde SS:DD olarak girin.")).toBeTruthy();
  expect(screen.getByText(/Geçerli bir IANA saat dilimi girin/)).toBeTruthy();
  expect(apply).not.toHaveBeenCalled();

  await user.clear(time);
  await user.clear(zone);
  await user.type(zone, "Etc/UTC");
  await user.click(save);
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ id: 1, time: null, zone: "Etc/UTC" }), demo.data_version);
});

test("deadline times display and preserve nonzero seconds until the time changes", async () => {
  const user = await detail();
  expect(screen.getByText(/16:00 · Europe\/Berlin/)).toBeTruthy();
  expect(screen.getByText("Yerel saatle 2 Oca 2027 · 18:00")).toBeTruthy();
  const withSeconds = {
    ...demo, projects: demo.projects.map(p => p.id === 1 ? {
      ...p, deadlines: p.deadlines.map(d => ({ ...d, time: "16:00:23", local: "2027-01-02T18:00:23+03:00" })),
    } : p),
  };
  snapshot.mockResolvedValue(withSeconds);
  async function editDeadline() {
    await user.click(screen.getByRole("button", { name: "Başvuru kaydını düzenle" }));
  }
  async function saveDeadline() {
    await user.click(screen.getByRole("button", { name: "Kaydet" }));
  }
  await editDeadline();
  await saveDeadline();
  expect(screen.getByText(/16:00:23 · Europe\/Berlin/)).toBeTruthy();
  expect(screen.getByText("Yerel saatle 2 Oca 2027 · 18:00:23")).toBeTruthy();
  await editDeadline();
  expect(screen.getByLabelText("Saat")).toHaveProperty("value", "16:00");
  await saveDeadline();
  expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ id: 1, time: "16:00:23" }), demo.data_version);
  await editDeadline();
  await user.clear(screen.getByLabelText("Saat"));
  await user.type(screen.getByLabelText("Saat"), "16:01");
  await saveDeadline();
  expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ id: 1, time: "16:01:00" }), demo.data_version);
});

test("project list names each unverified deadline when the main deadline is verified", async () => {
  snapshot.mockResolvedValue({
    ...demo, projects: demo.projects.map(p => p.id === 3 ? {
      ...p, deadlines: [
        p.deadlines[0]!,
        { ...p.deadlines[1]!, label: "Referans mektupları", verified: false },
        { ...p.deadlines[1]!, id: 99, label: "Portfolyo", verified: false },
      ],
    } : p),
  });
  await projectPage();
  const card = within(screen.getByRole("button", { name: /^Yapay Zekâ,/ }));
  expect(card.getByText("Referans mektupları tarihi doğrulanmadı")).toBeTruthy();
  expect(card.getByText("Portfolyo tarihi doğrulanmadı")).toBeTruthy();
  expect(card.queryByText("Başvuru tarihi doğrulanmadı")).toBeNull();
});

test("shared task deletion requires confirmation with the number of projects", async () => {
  const user = await detail();
  await user.click(screen.getByRole("button", { name: "Transkripti talep et kaydını sil" }));
  const dialog = within(screen.getByRole("alertdialog"));
  expect(dialog.getByText(/4 projeye bağlı/)).toBeTruthy();
  expect(apply).not.toHaveBeenCalled();
  await user.click(dialog.getByRole("button", { name: "Sil" }));
  expect(apply).toHaveBeenCalledWith({ type: "delete_task", id: 1 });
});

test("searching in a task preserves notes for hidden projects", async () => {
  const user = await detail();
  await user.click(screen.getByRole("button", { name: "Transkripti talep et kaydını düzenle" }));
  const dialog = within(screen.getByRole("dialog"));
  await user.type(dialog.getByLabelText("Proje ara"), "Dijital");
  await user.click(dialog.getByRole("checkbox", { name: /Dijital Medya/ }));
  await user.type(dialog.getByLabelText("Dijital Medya için not"), "Aslı");
  await user.click(dialog.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ type: "save_task", id: 1,
    projects: [
      { project_id: 1, note: "İngilizce ve onaylı kopya" }, { project_id: 2, note: "" },
      { project_id: 3, note: "Ders içerikleri eklenmeli" }, { project_id: 5, note: "" },
      { project_id: 6, note: "Aslı" },
    ],
  }), demo.data_version);
});

test("empty database creates the area and opens the first project form", async () => {
  const empty: Snapshot = { ...demo, next_deadline: null, areas: [], projects: [], tasks: [], today: emptyGroups };
  snapshot.mockResolvedValueOnce(empty).mockResolvedValue({ ...empty, areas: demo.areas.map(area => ({ ...area, fields: [] })) });
  apply.mockResolvedValueOnce(1);
  const user = userEvent.setup();
  render(<App/>);
  await user.click(await screen.findByRole("button", { name: /Yüksek Lisans alanını oluştur/ }));
  expect(apply).toHaveBeenCalledWith({ type: "create_area", name: "Yüksek Lisans",
    stages: demo.areas[0]!.stages.map(({ name, closed }) => ({ name, closed })),
  });
  const dialog = within(await screen.findByRole("dialog", { name: "Yeni proje" }));
  expect(dialog.queryByLabelText("Üniversite")).toBeNull();
  expect(dialog.queryByLabelText("Ülke")).toBeNull();
  await user.type(dialog.getByLabelText("Proje adı"), "Bilim");
  await user.click(dialog.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({
    type: "save_project", name: "Bilim", area_id: 1, stage_id: 1, id: null, values: [],
  }));
});

test("an API failure shows a Turkish toast without changing the task", async () => {
  apply.mockRejectedValueOnce({ code: "storage", message: "Database error" });
  const user = await home();
  const task = screen.getByRole("checkbox", { name: "Portfolyoyu yükle" });
  await user.click(task);
  await waitFor(() => expect(screen.getByText("Veritabanına erişilemedi.")).toBeTruthy());
  expect(task.getAttribute("aria-checked")).toBe("false");
  expect(snapshot).toHaveBeenCalledTimes(1);
});

test("deleting a project warns about orphaned tasks and returns to the project list", async () => {
  const user = await detail();
  await user.click(screen.getByRole("button", { name: "Projeyi sil" }));
  const dialog = within(screen.getByRole("alertdialog"));
  expect(dialog.getByText(/Yalnızca bu projeye bağlı görevler de silinecek/)).toBeTruthy();
  expect(apply).not.toHaveBeenCalled();
  snapshot.mockResolvedValue({ ...demo, projects: demo.projects.slice(1) });
  await user.click(dialog.getByRole("button", { name: "Sil" }));
  expect(apply).toHaveBeenCalledWith({ type: "delete_project", id: 1 });
  expect(await screen.findByRole("heading", { name: "Yüksek Lisans", level: 1 })).toBeTruthy();
  expect(screen.queryByRole("complementary", { name: "Proje ayrıntıları" })).toBeNull();
  expect(within(screen.getByRole("list", { name: "Projeler" })).queryByText("Veri Bilimi")).toBeNull();
});

test("editing a project sends the selected stage and preserves the other fields", async () => {
  const user = await detail();
  await user.click(screen.getByRole("button", { name: "Projeyi düzenle" }));
  const dialog = within(screen.getByRole("dialog"));
  const stage = dialog.getByRole("combobox", { name: "Aşama" });
  stage.focus();
  await user.keyboard("{Enter}");
  const option = screen.getByRole("option", { name: "Gönderildi" });
  expect(option.querySelector(".stage")?.textContent).toBe("Gönderildi");
  await user.keyboard("g");
  await waitFor(() => expect(document.activeElement).toBe(option));
  await user.keyboard("{Enter}");
  expect(document.activeElement).toBe(stage);
  await user.clear(dialog.getByLabelText("Beklenen yanıt"));
  await user.click(dialog.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenCalledWith({
    type: "save_project", id: 1, stage_id: 3, area_id: 1, name: "Veri Bilimi",
    values: demo.projects[0]!.values, waiting: "", notes: demo.projects[0]!.notes,
  }, demo.data_version);
});

test("changing stage in the project list keeps the project closed", async () => {
  const user = await projectPage();
  snapshot.mockResolvedValue({ ...demo, projects: demo.projects.map(p => p.id === 1 ? { ...p, stage_id: 3 } : p) });
  await user.click(screen.getByRole("button", { name: "Veri Bilimi aşaması: Hazırlanıyor" }));
  await user.click(screen.getByRole("menuitemradio", { name: "Gönderildi" }));
  expect(apply).toHaveBeenCalledWith({ type: "move_project", id: 1, stage_id: 3, index: 0 });
  expect(await screen.findByRole("button", { name: "Veri Bilimi aşaması: Gönderildi" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Veri Bilimi" })).toBeNull();
});

test("project buttons describe markers and open with Enter", async () => {
  const user = await projectPage();
  const waiting = "Yanıt bekleniyor: Bölümden ek süre onayı";
  const unverified = "Başvuru tarihi doğrulanmadı";
  const row = screen.getByRole("button", { name: /^Veri Bilimi,/, description: waiting });
  expect(within(row).getByTitle(waiting)).toBeTruthy();
  expect(within(screen.getByRole("button", { description: unverified })).getByTitle(unverified)).toBeTruthy();
  row.focus();
  await user.keyboard("{Enter}");
  expect(screen.getByRole("heading", { name: "Veri Bilimi" })).toBeTruthy();
});

async function board(columns = false) {
  const user = await projectPage();
  await user.click(screen.getByRole("button", { name: columns ? "Pano" : "Takvim" }));
  return user;
}

test("calendar uses local days, keeps date-only events and returns to the selected month", async () => {
  snapshot.mockResolvedValue({ ...demo, projects: demo.projects.map(p => p.id !== 1 ? p : {
    ...p, deadlines: [{ ...p.deadlines[0]!, date: "2027-01-31", time: "23:00:00",
      local: "2027-02-01T01:00:00+03:00", passed: false }],
  }) });
  const user = await board();
  const day = screen.getByRole("gridcell", { name: "7 Oca 2027" });
  const unverified = within(day).getByRole("button", { name: /Etkileşim Tasarımı.*Doğrulanmadı/ });
  expect(unverified.getAttribute("data-verified")).toBe("false");
  expect(unverified.querySelector("time")).toBeNull();
  expect(screen.getByRole("button", { name: /Mimarlık, Başvuru/ }).getAttribute("data-done")).toBe("true");
  expect(screen.queryByText("6 gün geçti")).toBeNull();
  await user.click(within(screen.getByRole("complementary", { name: "Yaklaşan tarihler" }))
    .getByRole("button", { name: /Veri Bilimi/ }));
  const feb = screen.getByRole("grid", { name: "Şubat 2027" });
  const event = within(within(feb).getByRole("gridcell", { name: "1 Şub 2027" }))
    .getByRole("button", { name: /Veri Bilimi.*01:00/ });
  expect(event.getAttribute("data-selected")).toBe("true");
  expect(event.querySelector("time")?.textContent).toBe("01:00");
  // With room to spare, the time leaves the first line to the program name.
  expect(event.firstElementChild?.textContent).toBe("Veri Bilimi");
  await user.click(event);
  expect(screen.getByText(/23:00 · Europe/)).toBeTruthy();
  expect(screen.getByText(/Yerel saatle 1 Şub 2027 · 01:00/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Projeyi aç" }));
  expect(screen.queryByRole("complementary", { name: "Yaklaşan tarihler" })).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByText("Paneli kapat")));
  await user.click(screen.getByRole("button", { name: "Paneli kapat" }));
  expect(screen.getByRole("grid", { name: "Şubat 2027" })).toBe(feb);
  expect(document.activeElement).toBe(event);
});

test("overflow opens the entire day and grid navigation crosses month boundaries", async () => {
  snapshot.mockResolvedValue({ ...demo, projects: demo.projects.map(p => p.id !== 2 ? p : {
    ...p, deadlines: Array.from({ length: 9 }, (_, i) => ({ ...p.deadlines[0]!, id: i + 100, label: "Belge " + i })),
  }) });
  const user = await board();
  await user.click(screen.getByRole("button", { name: /7 Oca 2027 · \+.* daha/ }));
  expect(within(screen.getByRole("dialog")).getAllByRole("button")).toHaveLength(9);
  await user.keyboard("{Escape}");
  screen.getByRole("button", { name: /^31 Oca 2027,/ }).focus();
  await user.keyboard("{ArrowRight}");
  expect(document.activeElement?.getAttribute("data-day")).toBe("2027-02-01");
});

test("moves use final positions even when snapshot order differs", () => {
  const projects = [...demo.projects].reverse();
  const down = planMove(projects, 1, 2, 4);
  expect(down.action.index).toBe(2);
  expect(ordered(down.projects, 2).map(p => p.id)).toEqual([2, 3, 1, 4]);
  expect(planMove(projects, 4, 2, 1).action.index).toBe(0);
  expect(planMove(projects, 4, 1, 6).action.index).toBe(1);
  expect(planMove(projects, 4, 1).action.index).toBe(2);
});

test("keyboard drag updates immediately and rolls back a failed move without opening detail", async () => {
  let reject!: (error: unknown) => void;
  apply.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
  const user = await board(true);
  const lane = (name: string) => within(screen.getByRole("region", { name }));
  lane("Hazırlanıyor").getByRole("button", { name: /Veri Bilimi/ }).focus();
  await user.keyboard("[Space]");
  await user.keyboard("{ArrowLeft}");
  await user.keyboard("[Space]");
  expect(apply).toHaveBeenCalledWith({ type: "move_project", id: 1, stage_id: 1, index: 0 }, demo.data_version);
  expect(lane("Araştırılıyor").getByText("Veri Bilimi")).toBeTruthy();
  reject({ code: "storage" });
  await screen.findByText("Veritabanına erişilemedi.");
  expect(lane("Hazırlanıyor").getByText("Veri Bilimi")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Veri Bilimi" })).toBeNull();
});

test.each([
  ["stage_not_empty", "Önce bu aşamadaki projeleri taşı."],
  ["last_stage", "Son aşama silinemez."],
])("stage deletion explains %s", async (code, message) => {
  apply.mockRejectedValueOnce({ code });
  const user = await board(true);
  await user.click(screen.getByRole("button", { name: "Aşamaları yönet" }));
  await user.click(screen.getByRole("button", { name: "Hazırlanıyor sil" }));
  await user.click(screen.getByRole("button", { name: "Sil" }));
  expect(apply).toHaveBeenCalledWith({ type: "delete_stage", id: 2 });
  expect(await screen.findByText(message)).toBeTruthy();
});

test("shared documents prioritize reach, compare notes and keep search and expansion on return", async () => {
  snapshot.mockResolvedValue({ ...demo, tasks: [
    { ...demo.tasks[0]!, id: 99, title: "Diploma", project_ids: [2, 3] }, ...demo.tasks,
  ] });
  const user = await home();
  await user.click(screen.getByRole("button", { name: "Ortak belgeler" }));
  expect(screen.getAllByRole("article").map(a => within(a).getByRole("checkbox").getAttribute("aria-label")))
    .toEqual(["Transkripti talep et", "Diploma"]);
  await user.click(screen.getByRole("button", { name: /Tamamlananlar/ }));
  expect(screen.getAllByRole("article")).toHaveLength(3);
  await user.type(screen.getByRole("searchbox"), "trans");
  const entry = within(screen.getByRole("article"));
  expect(screen.getByRole("img", { name: "Tamamlanan belgeler 1/3" })).toBeTruthy();
  expect(screen.getByText("3 belge, 13 proje ihtiyacını karşılıyor")).toBeTruthy();
  expect(screen.getByText("Şimdiye kadar 7 ihtiyaç karşılandı.")).toBeTruthy();
  expect(entry.getByText(/7 Oca 2027 · 3 gün kaldı/)).toBeTruthy();
  await user.click(entry.getByRole("button", { name: /^Transkripti.*4 proje/ }));
  expect(entry.getByText("İngilizce ve onaylı kopya")).toBeTruthy();
  expect(entry.getByText("Ders içerikleri eklenmeli")).toBeTruthy();
  await user.click(entry.getByRole("button", { name: /Veri Bilimi/ }));
  await user.click(screen.getByRole("button", { name: "Paneli kapat" }));
  await user.click(screen.getByRole("button", { name: "Bugün" }));
  await user.click(screen.getByRole("button", { name: "Ortak belgeler" }));
  expect(screen.getByRole("searchbox")).toHaveProperty("value", "trans");
  expect(entry.getByRole("button", { name: /Yapay Zekâ/ })).toBeTruthy();
});

test("columns keep their view and filter and start creation in the chosen stage", async () => {
  const user = await board(true);
  await user.click(screen.getByRole("checkbox", { name: "Tamamlananları gizle" }));
  expect(screen.queryByRole("button", { name: /Mimarlık/ })).toBeNull();
  const column = within(screen.getByRole("region", { name: "Hazırlanıyor" }));
  await user.click(column.getByRole("button", { name: /Veri Bilimi/ }));
  await user.click(screen.getByRole("button", { name: "Paneli kapat" }));
  expect(screen.getByRole("button", { name: "Pano", pressed: true })).toBeTruthy();
  expect(screen.getByRole("checkbox", { name: "Tamamlananları gizle" }).getAttribute("aria-checked")).toBe("true");
  await user.click(column.getByRole("button", { name: /proje ekle/ }));
  expect(within(screen.getByRole("dialog")).getByRole("combobox", { name: "Aşama" }).textContent).toBe("Hazırlanıyor");
});

async function moveStageUp() {
  const user = await board(true);
  await user.click(screen.getByRole("button", { name: "Aşamaları yönet" }));
  const list = within(screen.getByRole("list", { name: "Aşamaları yönet" }));
  // Give dnd-kit the row geometry missing in jsdom.
  list.getAllByRole("listitem").forEach((row, index) => {
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 52 * index, 460, 52));
  });
  list.getByRole("button", { name: "Hazırlanıyor aşamasını taşı" }).focus();
  await user.keyboard("[Space]{ArrowUp}");
  return { user, order: () => list.getAllByRole("listitem").map(row => row.dataset.stage) };
}

test("Escape cancels a stage drag without closing the window", async () => {
  const { user, order } = await moveStageUp();
  await user.keyboard("{Escape}");
  expect(screen.getByRole("dialog", { name: "Aşamaları yönet" })).toBeTruthy();
  expect(order()).toEqual(["1", "2", "3", "4"]);
  expect(apply).not.toHaveBeenCalled();
});

test("stage reorder respects additions and removals since pickup", async () => {
  const { user } = await moveStageUp();
  const area = demo.areas[0]!;
  const stages = [...area.stages.slice(0, 3), { ...area.stages[3]!, id: 5 }];
  snapshot.mockResolvedValueOnce({ ...demo, data_version: 2, areas: [{ ...area, stages }] });
  await user.keyboard("[Space]");
  expect(apply).toHaveBeenCalledWith({ type: "reorder_stages", area_id: 1, stage_ids: [2, 1, 3, 5] }, 2);
});

test("a failed reorder restores the stored order after showing the drop immediately", async () => {
  let reject!: (reason: unknown) => void;
  apply.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
  const { user, order } = await moveStageUp();
  await user.keyboard("[Space]");
  expect(order()).toEqual(["2", "1", "3", "4"]);
  await act(async () => reject({ code: "storage" }));
  expect(order()).toEqual(["1", "2", "3", "4"]);
});

test("stage controls reorder by id and save the closed flag", async () => {
  const { user } = await moveStageUp();
  await user.keyboard("[Space]");
  expect(apply).toHaveBeenCalledWith({ type: "reorder_stages", area_id: 1, stage_ids: [2, 1, 3, 4] }, demo.data_version);
  await user.click(screen.getByRole("button", { name: "Hazırlanıyor düzenle" }));
  await user.clear(screen.getByLabelText("Aşama adı"));
  await user.type(screen.getByLabelText("Aşama adı"), "Bitti");
  await user.click(screen.getByRole("checkbox", { name: "Kapalı aşama" }));
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenLastCalledWith({ type: "save_stage", area_id: 1, id: 2, closed: true, name: "Bitti" }, demo.data_version);
});


test("creating a project in another area resets the stage before saving", async () => {
  snapshot.mockResolvedValue({ ...demo, areas: [...demo.areas, {
    id: 2, name: "İkinci alan", fields: [], stages: [{ id: 5, name: "İlk", closed: false }],
  }] });
  const user = await home();
  await user.click(screen.getByRole("button", { name: "Yeni proje" }));
  expect(screen.getByRole("combobox", { name: "Aşama" }).textContent).toBe("Araştırılıyor");
  await user.type(screen.getByLabelText("Proje adı"), "Yeni program");
  await user.click(screen.getByRole("combobox", { name: "Alan" }));
  const option = screen.getByRole("option", { name: "İkinci alan" });
  expect(option.closest("[data-slot=dialog-content]")).toBeNull();
  await user.click(option);
  expect(screen.getByRole("combobox", { name: "Aşama" }).textContent).toBe("İlk");
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ type: "save_project", area_id: 2, stage_id: 5 }));
});

test("project fields switch by area and keep separate drafts even with the same label", async () => {
  snapshot.mockResolvedValue({ ...demo, areas: [...demo.areas, {
    id: 2, name: "İkinci alan", fields: [{ id: 3, name: "Üniversite", colored: false }],
    stages: [{ id: 5, name: "İlk", closed: false }],
  }] });
  const user = await projectPage();
  const list = within(screen.getByRole("list", { name: "Projeler" }));
  await user.click(areaButton("Yüksek Lisans"));
  expect(list.getAllByText("Ülke")).toHaveLength(demo.projects.length);
  expect(list.getAllByText("Almanya")).toHaveLength(2);
  await user.click(screen.getByRole("button", { name: "Yeni proje" }));
  const dialog = within(screen.getByRole("dialog", { name: "Yeni proje" }));
  await user.type(dialog.getByLabelText("Proje adı"), "Örnek");
  await user.type(dialog.getByLabelText("Üniversite"), "Kurgusal Akademi");
  await user.type(dialog.getByLabelText("Ülke"), "  XY  ");
  async function choose(area: string) {
    await user.click(dialog.getByRole("combobox", { name: "Alan" }));
    await user.click(screen.getByRole("option", { name: area }));
  }
  await choose("İkinci alan");
  expect(dialog.queryByLabelText("Ülke")).toBeNull();
  expect(dialog.getByLabelText("Üniversite")).toHaveProperty("value", "");
  await user.type(dialog.getByLabelText("Üniversite"), "Hayali Kolej");
  await choose("Yüksek Lisans");
  expect(dialog.getByLabelText("Üniversite")).toHaveProperty("value", "Kurgusal Akademi");
  await user.click(dialog.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ type: "save_project", area_id: 1,
    values: [{ field_id: 1, value: "Kurgusal Akademi" }, { field_id: 2, value: "XY" }],
  }));
});

test("area management adds, renames, reorders and confirms deletion of fields", async () => {
  const user = await home();
  await user.click(screen.getByRole("button", { name: "Alanları yönet" }));
  await user.click(screen.getByRole("button", { name: "Yüksek Lisans bilgileri" }));
  const first = demo.areas[0]!;
  const [subtitle, label] = first.fields;
  const extra = { id: 3, name: "Kampüs", colored: false };
  const updated = (fields: Snapshot["areas"][number]["fields"]) => ({ ...demo, areas: [{ ...first, fields }] });

  await user.click(screen.getByRole("button", { name: "Bilgi alanı ekle" }));
  await user.type(screen.getByLabelText("Bilgi alanı adı"), "Kampüs");
  snapshot.mockResolvedValue(updated([...first.fields, extra]));
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenLastCalledWith({ type: "save_field", id: null, area_id: 1, name: "Kampüs", colored: false });

  await user.click(screen.getByRole("button", { name: "Kampüs düzenle" }));
  await user.clear(screen.getByLabelText("Bilgi alanı adı"));
  await user.type(screen.getByLabelText("Bilgi alanı adı"), "Yerleşke");
  await user.click(screen.getByRole("checkbox", { name: "Renkli etiket" }));
  const renamed = { ...extra, name: "Yerleşke", colored: true };
  const uncolored = { ...label!, colored: false };
  snapshot.mockResolvedValue(updated([subtitle!, uncolored, renamed]));
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenLastCalledWith({ type: "save_field", id: 3, area_id: 1, name: "Yerleşke", colored: true }, demo.data_version);

  snapshot.mockResolvedValueOnce(updated([subtitle!, uncolored, renamed]))
    .mockResolvedValue(updated([subtitle!, renamed, uncolored]));
  await user.click(screen.getByRole("button", { name: "Yerleşke yukarı taşı" }));
  expect(apply).toHaveBeenLastCalledWith({ type: "reorder_fields", area_id: 1, field_ids: [1, 3, 2] }, demo.data_version);

  await user.click(screen.getByRole("button", { name: "Ülke sil" }));
  const confirmation = within(screen.getByRole("alertdialog"));
  expect(confirmation.getByText(/8 proje bu alandaki değerini kaybedecek/)).toBeTruthy();
  await user.click(confirmation.getByRole("button", { name: "Vazgeç" }));
  expect(apply).toHaveBeenCalledTimes(3);
  await user.click(screen.getByRole("button", { name: "Ülke sil" }));
  snapshot.mockResolvedValue({ ...updated([subtitle!, renamed]), projects: demo.projects.map(p => ({
    ...p, values: p.values.filter(v => v.field_id !== 2),
  })) });
  await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Sil" }));
  expect(apply).toHaveBeenLastCalledWith({ type: "delete_field", id: 2 });
  expect(screen.queryByRole("button", { name: "Ülke sil" })).toBeNull();
});

test("additional field values appear in detail and are searchable in shared documents", async () => {
  snapshot.mockResolvedValue({
    ...demo,
    areas: demo.areas.map(a => ({ ...a, fields: [...a.fields, { id: 3, name: "Kampüs", colored: false }] })),
    projects: demo.projects.map(p => p.id === 1
      ? { ...p, values: [...p.values, { field_id: 3, value: "Hayali Vadisi" }] } : p),
  });
  const user = await home();
  await user.click(screen.getByRole("button", { name: "Ortak belgeler" }));
  await user.type(screen.getByRole("searchbox", { name: "Ortak belgelerde ara" }), "Hayali Vadisi");
  await user.click(screen.getByRole("button", { name: /Transkripti talep et.*4 proje/ }));
  await user.click(screen.getByRole("button", { name: /Veri Bilimi/ }));
  expect(screen.getByRole("heading", { name: "Veri Bilimi" })).toBeTruthy();
  const field = screen.getByText("Kampüs");
  expect(field.tagName).toBe("DT");
  expect(field.nextElementSibling?.textContent).toBe("Hayali Vadisi");
});

test("the task priority picker displays the stored priority and submits a change", async () => {
  const user = await detail();
  await user.click(screen.getByRole("button", { name: "Transkripti talep et kaydını düzenle" }));
  const trigger = screen.getByRole("combobox", { name: "Öncelik" });
  expect(trigger.textContent).toBe("Yüksek");
  await user.click(trigger);
  const low = screen.getByRole("option", { name: "Düşük" });
  expect(low.querySelector("[data-priority=low]")).toBeTruthy();
  await user.click(low);
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ type: "save_task", id: 1, priority: "low" }), demo.data_version);
});

test("the area filter applies to all four views and can be cleared", async () => {
  snapshot.mockResolvedValue({
    ...demo, areas: [...demo.areas, { id: 2, name: "İkinci alan", fields: [], stages: [{ id: 5, name: "İlk", closed: false }] }],
    projects: demo.projects.map(p => p.id === 2 ? { ...p, area_id: 2, stage_id: 5 } : p),
  });
  const user = await board();
  await user.click(screen.getByRole("button", { name: "İkinci alan" }));
  expect(screen.queryByRole("button", { name: /Veri Bilimi, Başvuru/ })).toBeNull();
  expect(screen.getByRole("button", { name: /Etkileşim Tasarımı.*Doğrulanmadı/ })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Pano" }));
  expect(within(screen.getByRole("region", { name: "İlk" })).getByText("Etkileşim Tasarımı")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Hazırlanıyor" })).toBeNull();
  for (const name of ["Liste", "Çizelge", "Pano"]) {
    await user.click(screen.getByRole("button", { name }));
    expect(screen.queryByRole("button", { name: /Veri Bilimi/ })).toBeNull();
    expect(within(screen.getByRole("main")).getAllByText("Etkileşim Tasarımı").some(el => !el.closest("[hidden]"))).toBe(true);
  }
  await pickArea(user, /^Tüm alanlar/);
  expect(screen.getByRole("heading", { name: "Tüm alanlar", level: 1 })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Hazırlanıyor" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Pano", pressed: true })).toBeTruthy();
});

async function timedApp() {
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  await act(async () => { render(<App/>); });
  return visibility;
}

test("visible refreshes keep an edited form, its focus, and its controls intact", async () => {
  const visibility = await timedApp();
  fireEvent.click(screen.getByRole("button", { name: "Projeler" }));
  fireEvent.click(within(screen.getByRole("list", { name: "Projeler" })).getByText("Veri Bilimi"));
  fireEvent.click(screen.getByRole("button", { name: "Projeyi düzenle" }));
  const dialog = screen.getByRole("dialog");
  const field = within(dialog).getByLabelText("Proje adı");
  act(() => { field.focus(); });
  fireEvent.change(field, { target: { value: "Veri Bilimi taslak" } });

  const updated = { ...demo, projects: demo.projects.map(p =>
    p.id === 1 ? { ...p, name: "Yeni anlık görüntü" } : p) };
  snapshot.mockResolvedValue(updated);
  await act(() => vi.advanceTimersByTimeAsync(59_999));
  expect(snapshot).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByRole("dialog")).toBe(dialog);
  expect(screen.getByText("Yeni anlık görüntü", { selector: "h1" })).toBeTruthy();
  expect(field).toHaveProperty("value", "Veri Bilimi taslak");
  expect(document.activeElement).toBe(field);
  expect(within(dialog).getByRole("button", { name: "Kaydet" })).toHaveProperty("disabled", false);

  visibility.mockReturnValue("hidden");
  fireEvent(document, new Event("visibilitychange"));
  fireEvent.focus(window);
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(snapshot).toHaveBeenCalledTimes(2);
  visibility.mockReturnValue("visible");
  await act(async () => { fireEvent(document, new Event("visibilitychange")); });
  expect(snapshot).toHaveBeenCalledTimes(3);
  await act(async () => { fireEvent.focus(window); });
  expect(snapshot).toHaveBeenCalledTimes(4);
  expect(document.activeElement).toBe(field);
});

test("a refresh started before a write cannot replace the committed snapshot", async () => {
  await timedApp();
  let finishRefresh!: (data: Snapshot) => void;
  snapshot.mockImplementationOnce(() => new Promise(resolve => { finishRefresh = resolve; }));
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(snapshot).toHaveBeenCalledTimes(2);
  const task = screen.getByRole("checkbox", { name: "Portfolyoyu yükle" });
  expect(task).toHaveProperty("disabled", false);

  let finishWrite!: (id: null) => void;
  apply.mockImplementationOnce(() => new Promise(resolve => { finishWrite = resolve; }));
  fireEvent.click(task);
  expect(apply).toHaveBeenCalledWith({ type: "set_task_done", id: 4, done: true });
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  fireEvent.focus(window);
  expect(snapshot).toHaveBeenCalledTimes(2);

  snapshot.mockResolvedValue({ ...demo, today: { ...demo.today, overdue: [] } });
  await act(async () => { finishWrite(null); });
  expect(snapshot).toHaveBeenCalledTimes(3);
  expect(screen.queryByRole("checkbox", { name: "Portfolyoyu yükle" })).toBeNull();
  await act(async () => { finishRefresh(demo); });
  expect(screen.queryByRole("checkbox", { name: "Portfolyoyu yükle" })).toBeNull();
});

test("background failures keep data and report once per failure streak", async () => {
  await timedApp();
  fireEvent.click(screen.getByRole("button", { name: "Projeler" }));
  const error = vi.spyOn(toast, "error");
  const row = screen.getByRole("button", { name: /Veri Bilimi,.*Gecikmiş/ });
  snapshot.mockRejectedValue(new Error("Read failed"));
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(snapshot).toHaveBeenCalledTimes(3);
  expect(error).toHaveBeenCalledExactlyOnceWith("Güncel veriler alınamadı.");
  expect(screen.getByRole("button", { name: /Veri Bilimi,.*Gecikmiş/ })).toBe(row);
  expect(screen.queryByText("Yükleniyor…")).toBeNull();

  snapshot.mockResolvedValue(demo);
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  snapshot.mockRejectedValue(new Error("Read failed again"));
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(error).toHaveBeenCalledTimes(2);
});

test("a timed refresh leaves open menus, event popovers and keyboard drags in place", async () => {
  await timedApp();
  fireEvent.click(screen.getByRole("button", { name: "Projeler" }));
  const stage = screen.getByRole("button", { name: /Veri Bilimi aşaması/ });
  fireEvent.keyDown(stage, { key: "Enter", code: "Enter" });
  const menu = screen.getByRole("menu");
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(screen.getByRole("menu")).toBe(menu);
  fireEvent.keyDown(menu, { key: "Escape", code: "Escape" });
  await act(() => vi.advanceTimersByTimeAsync(0));

  fireEvent.click(screen.getByRole("button", { name: "Takvim" }));
  const grid = within(screen.getByRole("grid"));
  const event = grid.getByRole("button", { name: /Veri Bilimi, Başvuru/ });
  fireEvent.click(event);
  const popover = screen.getByRole("dialog", { name: /Veri Bilimi, Başvuru/ });
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(screen.getByRole("dialog", { name: /Veri Bilimi, Başvuru/ })).toBe(popover);
  fireEvent.keyDown(popover, { key: "Escape", code: "Escape" });

  fireEvent.click(screen.getByRole("button", { name: "Pano" }));
  const lane = within(screen.getByRole("region", { name: "Hazırlanıyor" }));
  const card = lane.getByRole("button", { name: /Veri Bilimi/ });
  act(() => { card.focus(); });
  fireEvent.keyDown(card, { key: " ", code: "Space" });
  const moved = { ...demo, projects: demo.projects.map(p => p.id === 1 ? { ...p, stage_id: 3 } : p) };
  snapshot.mockResolvedValue(moved);
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(snapshot).toHaveBeenCalledTimes(1);
  expect(lane.getByRole("button", { name: /Veri Bilimi/ })).toBe(card);
  expect(card.getAttribute("data-dragging")).toBe("true");
  fireEvent.keyDown(card, { key: "Escape", code: "Escape" });
  await act(async () => { fireEvent.focus(window); });
  expect(within(screen.getByRole("region", { name: "Gönderildi" }))
    .getByRole("button", { name: /Veri Bilimi/ })).toBeTruthy();
});

test("countdowns use the local day in both list and columns", async () => {
  snapshot.mockResolvedValue({ ...demo, projects: demo.projects.map(p => p.id !== 1 ? p : {
    ...p, days_left: 0, deadlines: [{ ...p.deadlines[0]!, date: "2027-01-03", time: "23:00:00",
      local: "2027-01-04T01:00:00+03:00", days_left: 0 }],
  }) });
  const user = await projectPage();
  const row = within(screen.getByRole("button", { name: /^Veri Bilimi,/ }).closest<HTMLElement>("[role=listitem]")!);
  expect(row.getByText("Bugün")).toBeTruthy();
  expect(row.getByText("4 Oca 2027")).toBeTruthy();
  expect(row.queryByText("3 Oca 2027")).toBeNull();

  await user.click(screen.getByRole("button", { name: "Pano" }));
  const card = within(screen.getByRole("button", { name: /Veri Bilimi.*Bugün/ }));
  expect(card.getByText("4 Oca 2027")).toBeTruthy();
  expect(card.queryByText("3 Oca 2027")).toBeNull();
  await user.click(card.getByText("Veri Bilimi"));
  expect(screen.getByText(/3 Oca 2027 · 23:00/)).toBeTruthy();
  expect(screen.getByText(/Yerel saatle 4 Oca 2027 · 01:00/)).toBeTruthy();
});

test("calendar sorts exact instants before deadlines without an instant on the same day", async () => {
  const base = { ...demo.projects[0]!.deadlines[0]!, date: "2027-01-08", days_left: 4, passed: false };
  const entries = [
    { ...base, id: 92, label: "Yalnızca tarih", time: null, zone: null, local: null },
    { ...base, id: 91, label: "Yalnızca saat", time: "00:00:00", zone: null, local: null },
    { ...base, id: 93, label: "Sonraki an", local: "2027-01-08T01:30:00.123456789+01:00" },
    { ...base, id: 94, label: "Önceki an", local: "2027-01-08T02:30:00.123456788+02:00" },
  ];
  snapshot.mockResolvedValue({ ...demo, projects: demo.projects.slice(0, 4).map((p, index) => ({
    ...p, deadlines: [entries[index]!],
  })) });
  await board();
  const upcoming = within(screen.getByRole("complementary", { name: "Yaklaşan tarihler" }));
  expect(upcoming.getAllByRole("button").map(button => button.children[1]?.textContent))
    .toEqual(["Önceki an", "Sonraki an", "Yalnızca saat", "Yalnızca tarih"]);
});

test("sidebar creates, renames, and confirms deletion of areas until welcome returns", async () => {
  const user = await home();
  const first = demo.areas[0]!;
  const second = { ...first, id: 2, name: "Bahar Başvuruları", stages: first.stages.map(s => ({ ...s, id: s.id + 4 })) };
  await user.click(screen.getByRole("button", { name: "Alanları yönet" }));
  const manager = () => within(screen.getByRole("dialog", { name: "Alanları yönet" }));
  await user.click(manager().getByRole("button", { name: "Yeni alan" }));
  expect(manager().getByRole("button", { name: "Oluştur" })).toHaveProperty("disabled", true);
  expect(manager().getByRole("radio", { name: "Genel", checked: true })).toBeTruthy();
  await user.click(manager().getByRole("radio", { name: "Başvuru" }));
  await user.type(manager().getByLabelText("Alan adı"), second.name);
  snapshot.mockResolvedValue({ ...demo, areas: [first, second] });
  apply.mockResolvedValueOnce(second.id);
  await user.click(manager().getByRole("button", { name: "Oluştur" }));
  expect(apply).toHaveBeenLastCalledWith({ type: "create_area", name: second.name, stages: [
    { name: "Araştırılıyor", closed: false }, { name: "Hazırlanıyor", closed: false },
    { name: "Gönderildi", closed: true }, { name: "Sonuçlandı", closed: true },
  ] });
  await user.click(manager().getByRole("button", { name: second.name + " alanının adını değiştir" }));
  const name = manager().getByLabelText("Alan adı");
  await user.clear(name);
  await user.type(name, "Güz Başvuruları");
  const renamed = { ...second, name: "Güz Başvuruları" };
  snapshot.mockResolvedValue({ ...demo, areas: [first, renamed] });
  await user.click(manager().getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenLastCalledWith({ type: "rename_area", name: renamed.name, id: second.id });

  await user.click(manager().getByRole("button", { name: renamed.name + " alanını sil" }));
  const confirmation = () => within(screen.getByRole("alertdialog"));
  expect(confirmation().getByText(/0 proje silinecek/)).toBeTruthy();
  expect(confirmation().getByText(/Yalnızca bu projelere bağlı görevler de silinecek/)).toBeTruthy();
  const input = confirmation().getByRole("textbox");
  const remove = confirmation().getByRole("button", { name: "Alanı sil" });
  await user.type(input, "Yanlış alan");
  expect(remove).toHaveProperty("disabled", true);
  await user.clear(input);
  await user.type(input, renamed.name);
  snapshot.mockResolvedValue(demo);
  await user.click(remove);
  expect(apply).toHaveBeenLastCalledWith({ type: "delete_area", id: second.id });
  await user.click(manager().getByRole("button", { name: first.name + " alanını sil" }));
  expect(confirmation().getByText(/8 proje silinecek/)).toBeTruthy();
  await user.type(confirmation().getByRole("textbox"), first.name);
  snapshot.mockResolvedValue({ ...demo, areas: [], projects: [], tasks: [], today: emptyGroups });
  await user.click(confirmation().getByRole("button", { name: "Alanı sil" }));
  expect(apply).toHaveBeenLastCalledWith({ type: "delete_area", id: first.id });
  expect(screen.getByRole("heading", { name: "Hoş geldin!" })).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("today expands beyond five tasks and shows the linked programs", async () => {
  snapshot.mockResolvedValue({ ...demo, today: { ...emptyGroups, due_today: [4, 1, 3, 5, 6, 7] } });
  const user = await home();
  const today = within(screen.getByRole("heading", { name: "Yapılacaklar", level: 2 }).closest("section")!);
  expect(today.getAllByRole("checkbox")).toHaveLength(5);
  expect(today.getByText("Etkileşim Tasarımı")).toBeTruthy();
  await user.hover(today.getByText("4 proje"));
  const tooltip = await screen.findByRole("tooltip");
  for (const program of ["Veri Bilimi", "Etkileşim Tasarımı", "Yapay Zekâ", "Bilişsel Bilimler"]) {
    expect(tooltip.textContent).toContain(program);
  }
  await user.click(today.getByRole("button", { name: "Tümünü göster (6)" }));
  expect(today.getAllByRole("checkbox")).toHaveLength(6);
  expect(today.getByText("Dijital Medya")).toBeTruthy();
  await user.click(today.getByRole("button", { name: "Daha az göster" }));
  expect(today.getAllByRole("checkbox")).toHaveLength(5);
  expect(document.querySelector("[data-finishing]")).toBeNull();
});

test("an unrelated edit preserves a multiline waiting note", async () => {
  const waiting = "Bölüme soruldu.\n\nYanıt bekleniyor.";
  snapshot.mockResolvedValue({ ...demo, projects: [{ ...demo.projects[0]!, waiting }, ...demo.projects.slice(1)] });
  const user = await detail();
  await user.click(screen.getByRole("button", { name: "Projeyi düzenle" }));
  const input = screen.getByLabelText("Beklenen yanıt");
  expect(input.tagName).toBe("TEXTAREA");
  expect(input).toHaveProperty("value", waiting);
  await user.type(screen.getByLabelText("Üniversite"), " Enstitüsü");
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ type: "save_project", waiting }), demo.data_version);
});

test("failed initial load explains the failure and can be retried", async () => {
  snapshot.mockRejectedValueOnce(new Error("Read failed"));
  const user = userEvent.setup();
  render(<App/>);
  expect((await screen.findByRole("alert")).textContent).toBe("Veriler açılamadı. Hiçbir veri silinmedi.");
  await user.click(screen.getByRole("button", { name: "Tekrar dene" }));
  expect(await screen.findByRole("heading", { name: "Bugün", level: 1 })).toBeTruthy();
  expect(snapshot).toHaveBeenCalledTimes(2);
});

const sampleBackups = [{ day: "2030-01-02", size: 48000 }, { day: "2030-01-01", size: 24000 }];

test("settings shows backup status and lets the user cancel a dated restore", async () => {
  backupStatus.mockResolvedValue({ backups: sampleBackups, last_failure: true });
  const user = await home();
  await user.click(screen.getByRole("button", { name: "Ayarlar" }));
  await user.click(screen.getByRole("tab", { name: "Yedekler" }));
  const list = within(await screen.findByRole("list", { name: "Yedekler" }));
  expect(list.getAllByRole("listitem").map(row => row.querySelector("time")?.dateTime)).toEqual([
    "2030-01-02", "2030-01-01",
  ]);
  expect(screen.getByText(/Son yedek.*2 Oca 2030/)).toBeTruthy();
  expect(screen.getByText("Yedekler yalnızca bu bilgisayarda saklanır.")).toBeTruthy();
  expect(screen.getByText(/Günlük yedek alınamadı/)).toBeTruthy();
  await user.click(list.getAllByRole("button", { name: "Geri yükle" })[1]!);
  const confirmation = screen.getByRole("alertdialog", { name: /1 Oca 2030/ });
  expect(confirmation.textContent).toContain("sonraki değişikliklerin");
  expect(confirmation.textContent).toContain("Mevcut durum önce ayrıca yedeklenecek.");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(restoreBackup).not.toHaveBeenCalled();
});

async function restoreFirstBackup(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Ayarlar" }));
  await user.click(screen.getByRole("tab", { name: "Yedekler" }));
  const backups = within(await screen.findByRole("list", { name: "Yedekler" }));
  await user.click(backups.getAllByRole("button", { name: "Geri yükle" })[0]!);
  await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Geri yükle" }));
}

test("restore reloads the data, closes a removed project, and dismisses undo", async () => {
  backupStatus.mockResolvedValue({ backups: sampleBackups, last_failure: false });
  const user = await detail();
  const completed = vi.spyOn(toast, "success");
  const dismissed = vi.spyOn(toast, "dismiss");
  await user.click(screen.getByRole("button", { name: "Transkripti talep et kaydını sil" }));
  apply.mockResolvedValueOnce(42);
  await user.click(within(screen.getByRole("alertdialog")).getByText("Sil"));
  const undo = completed.mock.calls[0]![1]?.action;
  if (!undo || typeof undo !== "object" || !("onClick" in undo)) throw new Error("Missing undo");
  const id = completed.mock.results[0]!.value;
  snapshot.mockResolvedValueOnce({ ...demo, projects: demo.projects.filter(project => project.name !== "Veri Bilimi") });
  await restoreFirstBackup(user);
  expect(restoreBackup).toHaveBeenCalledExactlyOnceWith("2030-01-02");
  expect(snapshot).toHaveBeenCalledTimes(3);
  expect(await screen.findByText("Yedek geri yüklendi.")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Veri Bilimi" })).toBeNull();
  expect(document.querySelector("[data-celebrating], [data-finishing]")).toBeNull();
  expect(dismissed).toHaveBeenCalledWith(id);
  await act(async () => { undo.onClick({} as React.MouseEvent<HTMLButtonElement>); });
  expect(apply).toHaveBeenCalledTimes(1);
});

test("the English load-error screen lists backups and can restore after a failure", async () => {
  localStorage.setItem("pimp.settings", '{"language":"en"}');
  snapshot.mockRejectedValueOnce(new Error("Read failed"));
  backupStatus.mockResolvedValue({ backups: sampleBackups, last_failure: false });
  restoreBackup.mockRejectedValueOnce({ code: "backup" });
  const user = userEvent.setup();
  render(<App/>);
  expect(await screen.findByText(/Could not open your data/)).toBeTruthy();
  const list = within(await screen.findByRole("list", { name: "Backups" }));
  async function confirm() {
    await user.click(list.getAllByRole("button", { name: "Restore" })[0]!);
    await user.click(within(screen.getByRole("alertdialog", { name: /2 Jan 2030/ })).getByRole("button", { name: "Restore" }));
  }
  await confirm();
  expect(await screen.findByText("Could not complete the backup operation.")).toBeTruthy();
  expect(snapshot).toHaveBeenCalledTimes(1);
  const success = vi.spyOn(toast, "success");
  await confirm();
  expect(await screen.findByRole("heading", { name: "Today", level: 1 })).toBeTruthy();
  expect(success).toHaveBeenCalledExactlyOnceWith("Backup restored.", expect.anything());
  expect(restoreBackup).toHaveBeenLastCalledWith("2030-01-02");
});

test("keyboard settings apply the theme immediately and retain it across mounts", async () => {
  const user = await home();
  const root = document.documentElement;
  expect(root.classList.contains("dark")).toBe(false);
  screen.getByRole("button", { name: "Yüksek Lisans" }).focus();
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Ayarlar" }));
  await user.keyboard("{Enter}");
  const dialog = within(await screen.findByRole("dialog", { name: "Ayarlar" }));
  expect(dialog.getByRole("radio", { name: "Açık", checked: true })).toBeTruthy();
  const selected = (name: string) => expect(document.activeElement).toBe(dialog.getByRole("tab", { name, selected: true }));
  selected("Görünüm");
  await user.keyboard("{ArrowDown}");
  selected("Dil");
  expect(dialog.queryByRole("group", { name: "Tema" })).toBeNull();
  await user.keyboard("{End}");
  selected("Yedekler");
  await user.keyboard("{ArrowUp}");
  selected("API anahtarları");
  await user.keyboard("{ArrowUp}");
  selected("Hafıza");
  await user.keyboard("{Home}");
  selected("Görünüm");
  await user.tab();
  await user.tab();
  await user.keyboard("{ArrowRight}");
  expect(dialog.getByRole("radio", { name: "Koyu", checked: true })).toBeTruthy();
  expect(root.classList.contains("dark")).toBe(true);
  await user.keyboard("{Escape}");
  cleanup();
  root.classList.remove("dark", "black");
  await home();
  expect(root.classList.contains("dark")).toBe(true);
});

test("black persists and disables accent controls while keeping the stored accent", async () => {
  localStorage.setItem("pimp.settings", '{"accent":"pink"}');
  const user = await home();
  const root = document.documentElement;
  await user.click(screen.getByRole("button", { name: "Ayarlar" }));
  screen.getByRole("radio", { name: "Koyu" }).focus();
  await user.keyboard("{ArrowRight}");
  expect(screen.getByRole("radio", { name: "Siyah", checked: true })).toBeTruthy();
  expect(root.classList.contains("dark")).toBe(true);
  expect(root.classList.contains("black")).toBe(true);
  const blue = screen.getByRole("radio", { name: "Mavi" });
  expect(blue.matches(":disabled")).toBe(true);
  expect(screen.getByText("Siyah temada vurgu rengi kullanılmaz.")).toBeTruthy();
  await user.click(blue);
  expect(JSON.parse(localStorage.getItem("pimp.settings")!)).toMatchObject({ theme: "black", accent: "pink" });

  await user.click(screen.getByRole("tab", { name: "Dil" }));
  await user.click(screen.getByRole("radio", { name: "English" }));
  cleanup();
  root.classList.remove("dark", "black");
  render(<App/>);
  await user.click(await screen.findByRole("button", { name: "Settings" }));
  expect(root.classList.contains("dark")).toBe(true);
  expect(root.classList.contains("black")).toBe(true);
  expect(screen.getByRole("radio", { name: "Black", checked: true })).toBeTruthy();
  expect(screen.getByText("Accent colors are unavailable in the Black theme.")).toBeTruthy();

  await user.click(screen.getByRole("radio", { name: "Dark" }));
  expect(root.classList.contains("dark")).toBe(true);
  expect(root.classList.contains("black")).toBe(false);
  expect(screen.getByRole("radio", { name: "Pink", checked: true }).matches(":disabled")).toBe(false);
  expect(root.dataset.accent).toBe("pink");
  await user.click(screen.getByRole("radio", { name: "Light" }));
  expect(root.classList.contains("dark")).toBe(false);
  expect(root.classList.contains("black")).toBe(false);
});

test.each(["{", "null", '{"theme":"unknown"}'])("ignores malformed settings %s", async stored => {
  localStorage.setItem("pimp.settings", stored);
  document.documentElement.classList.add("dark", "black");
  await home();
  expect(document.documentElement.classList.contains("dark")).toBe(false);
  expect(document.documentElement.classList.contains("black")).toBe(false);
});

test("theme remains usable without storage", async () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error(); });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error(); });
  const user = await home();
  await user.click(screen.getByRole("button", { name: "Ayarlar" }));
  await user.click(screen.getByRole("radio", { name: "Koyu" }));
  expect(document.documentElement.classList.contains("dark")).toBe(true);
});

test("accent radios apply the selection by keyboard and persist across mounts", async () => {
  const user = await home();
  const root = document.documentElement;
  expect(root.dataset.accent).toBe("indigo");
  await user.click(screen.getByRole("button", { name: "Ayarlar" }));
  const group = within(screen.getByRole("group", { name: "Vurgu rengi" }));
  expect(group.getAllByRole("radio").map(radio => radio.closest("label")?.textContent))
    .toEqual(["Mor", "Pembe", "Mavi", "Yeşil", "Turuncu"]);
  group.getByRole("radio", { name: "Mor", checked: true }).focus();
  await user.keyboard("{ArrowRight}");
  expect(group.getByRole("radio", { name: "Pembe", checked: true })).toBeTruthy();
  expect(root.dataset.accent).toBe("pink");
  expect(JSON.parse(localStorage.getItem("pimp.settings")!)).toMatchObject({ accent: "pink" });

  await user.click(screen.getByRole("tab", { name: "Dil" }));
  await user.click(screen.getByRole("radio", { name: "English" }));
  cleanup();
  delete root.dataset.accent;
  render(<App/>);
  await user.click(await screen.findByRole("button", { name: "Settings" }));
  const english = within(screen.getByRole("group", { name: "Accent color" }));
  expect(english.getAllByRole("radio").map(radio => radio.closest("label")?.textContent))
    .toEqual(["Indigo", "Pink", "Blue", "Green", "Orange"]);
  expect(english.getByRole("radio", { name: "Pink", checked: true })).toBeTruthy();
  expect(root.dataset.accent).toBe("pink");
});

test.each([{ accent: "purple" }, { accent: ["pink"] }, { accent: null }])("invalid settings %j fall back to indigo", async stored => {
  localStorage.setItem("pimp.settings", JSON.stringify({ ...stored, theme: "dark" }));
  await home();
  expect(document.documentElement.dataset.accent).toBe("indigo");
  expect(document.documentElement.classList.contains("dark")).toBe(true);
});

test("list arrows preview only when open, while Escape dismisses the top layer first", async () => {
  const user = await projectPage();
  const first = screen.getByRole("button", { name: /^Veri Bilimi,/ });
  const second = screen.getByRole("button", { name: /^Etkileşim Tasarımı,/ });
  first.focus();
  await user.keyboard("{ArrowDown}");
  expect(document.activeElement).toBe(second);
  expect(screen.queryByText("Paneli kapat")).toBeNull();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(document.activeElement).toBe(screen.getByText("Paneli kapat")));
  second.focus();
  await user.keyboard("{ArrowUp}");
  expect(document.activeElement).toBe(first);
  expect(screen.getByRole("heading", { name: "Veri Bilimi" })).toBeTruthy();
  await user.click(within(screen.getByRole("list", { name: "Projeler" })).getByRole("button", { name: /Veri Bilimi aşaması/ }));
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("menu")).toBeNull();
  await user.click(screen.getByText("Projeyi düzenle"));
  await user.keyboard("{Control>}k{/Control}");
  expect(screen.queryByText("Proje, görev veya sayfa ara")).toBeNull();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("Paneli kapat")).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(screen.queryByText("Paneli kapat")).toBeNull();
  expect(document.activeElement).toBe(first);
  await user.click(first);
  await user.click(screen.getByText("Paneli kapat"));
  expect(document.activeElement).toBe(first);
});

test("search uses Turkish casing across fields, project names and pages", async () => {
  const user = await home();
  const trigger = screen.getByRole("button", { name: "Ara" });
  await user.click(trigger);
  await user.keyboard("ALMANYA");
  expect(screen.getAllByRole("option")).toHaveLength(2);
  await user.keyboard("{ArrowDown}{Enter}");
  expect(screen.getByRole("heading", { name: "Yapay Zekâ" })).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByText("Paneli kapat")));
  await user.keyboard("{Escape}");
  expect(document.activeElement).toBe(trigger);
  await user.keyboard("{Control>}k{/Control}TASARIM");
  expect(screen.getAllByRole("option")).toHaveLength(3);
  await user.keyboard("{ArrowUp}{Enter}");
  expect(screen.getByRole("heading", { name: "Kentsel Tasarım" })).toBeTruthy();
  await user.keyboard("{Control>}k{/Control}PROJELER{Enter}");
  expect(screen.getByRole("heading", { name: "Yüksek Lisans", level: 1 })).toBeTruthy();
});

test("remembers the view and hide-done independently of malformed preferences", async () => {
  localStorage.setItem("pimp.settings", '{"view":"other","hideDone":"false","theme":"dark"}');
  const user = await projectPage();
  expect(screen.getByRole("button", { name: "Liste", pressed: true })).toBeTruthy();
  await user.click(screen.getByRole("checkbox", { name: "Tamamlananları gizle", checked: false }));
  await user.click(screen.getByRole("button", { name: "Çizelge" }));
  cleanup();
  await projectPage();
  expect(screen.getByRole("button", { name: "Çizelge", pressed: true })).toBeTruthy();
  expect(screen.getByRole("checkbox", { name: "Tamamlananları gizle", checked: true })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Mimarlık/ })).toBeNull();
  expect(document.documentElement.classList.contains("dark")).toBe(true);
});

test("timeline places local dates, late and undated projects, secondary deadlines and tasks", async () => {
  snapshot.mockResolvedValue({ ...demo, projects: demo.projects.map(p => {
    const date = p.deadlines[0]!;
    if (p.id === 2) return { ...p, days_left: 0, deadlines: [{ ...date, date: "2027-01-03",
      local: "2027-01-04T00:30:00+03:00", days_left: 0 }] };
    if (p.id === 4) return { ...p, days_left: 100, deadlines: [{ ...date, date: "2027-04-14", days_left: 100 }] };
    return p;
  }) });
  const user = await projectPage();
  await user.click(screen.getByRole("button", { name: "Çizelge" }));
  const row = (name: string) => screen.getByRole("button", { name: new RegExp(name) });
  const end = (name: string) => row(name).querySelector<HTMLElement>(".axis")!.style.getPropertyValue("--end");
  expect(end("Veri Bilimi")).toBe("0%");
  expect(within(row("Veri Bilimi")).getByText(/Gecikmiş/)).toBeTruthy();
  expect(end("Etkileşim Tasarımı")).toBe("0%");
  expect(within(row("Etkileşim Tasarımı")).getByText("4 Oca 2027")).toBeTruthy();
  expect(end("Bilişsel Bilimler")).toBe("25%");
  expect(end("Kentsel Tasarım")).toBe("100%");
  expect(within(row("Kentsel Tasarım")).getByText("14 Nis 2027")).toBeTruthy();
  expect(row("Dijital Medya").querySelector(".time-bar")).toBeNull();
  expect(row("Dijital Medya").closest("section")?.querySelector("h2")?.textContent).toBe("Tarihi olmayanlar");
  const ai = within(row("Yapay Zekâ"));
  expect(parseFloat(ai.getByRole("img", { name: /Referans ·/ }).querySelector<HTMLElement>(".milestone")!.style.left)).toBeCloseTo(11 / 84 * 100);
  expect(parseFloat(ai.getByRole("img", { name: /Referans mektubunu/ }).style.left)).toBeCloseTo(6 / 84 * 100);
  expect(ai.getByRole("img", { name: /Transkripti/ }).style.left).toBe("0%");
});

test("creating a project opens the panel beside Today and returns focus to creation", async () => {
  const user = await home();
  const add = screen.getByRole("button", { name: "Yeni proje" });
  await user.click(add);
  await user.type(screen.getByLabelText("Proje adı"), "Yeni program");
  apply.mockResolvedValueOnce(90);
  snapshot.mockResolvedValue({ ...demo, projects: [...demo.projects, { ...demo.projects[5]!, id: 90, name: "Yeni program" }] });
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  expect(screen.getByRole("heading", { name: "Yeni program" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Bugün", level: 1 })).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByText("Paneli kapat")));
  await user.keyboard("{Escape}");
  expect(document.activeElement).toBe(add);
});

test("keyboard moves count filtered cards in the destination", async () => {
  const user = await board(true);
  await user.click(screen.getByRole("button", { name: /Riskli 3/ }));
  expect(screen.queryByRole("button", { name: /Bilişsel Bilimler/ })).toBeNull();
  screen.getByRole("button", { name: /Etkileşim Tasarımı/ }).focus();
  await user.keyboard("[Space]{ArrowLeft}[Space]");
  expect(apply).toHaveBeenCalledWith({ type: "move_project", id: 2, stage_id: 1, index: 2 }, demo.data_version);
});

test("switching views keeps the project panel and the health filter", async () => {
  const user = await projectPage();
  await user.click(screen.getByRole("button", { name: /Riskli 3/ }));
  await user.click(screen.getByRole("button", { name: /^Yapay Zekâ,/ }));
  const panel = screen.getByRole("complementary", { name: "Proje ayrıntıları" });
  for (const name of ["Pano", "Takvim", "Çizelge", "Liste"]) {
    await user.click(screen.getByRole("button", { name }));
    expect(screen.getByRole("complementary", { name: "Proje ayrıntıları" })).toBe(panel);
    expect(screen.queryByRole("button", { name: /Veri Bilimi/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Riskli 3/, pressed: true })).toBeTruthy();
  }
});

test("Today keeps the late project visible alongside the next deadline and active timeline", async () => {
  const user = await home();
  const next = screen.getByRole("button", { name: /Etkileşim Tasarımı.*Noorderlicht.*Başvuru.*Doğrulanmadı.*3 gün kaldı.*1\/3 görev tamam/ });
  expect(screen.getByRole("heading", { name: "Önümüzdeki 12 hafta" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Mimarlık/ })).toBeNull();
  expect(screen.getByText("Bugün bitirmek istediklerini yıldızla.")).toBeTruthy();
  await user.click(next);
  expect(screen.getByRole("heading", { name: "Etkileşim Tasarımı" })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /Gecikmiş proje · Veri Bilimi/ }));
  expect(screen.getByRole("heading", { name: "Veri Bilimi" })).toBeTruthy();
});

test("Today handles an area with no projects and offers creation", async () => {
  snapshot.mockResolvedValue({ ...demo, projects: [], tasks: [], next_deadline: null, today: emptyGroups });
  const user = await home();
  expect(screen.getByText(/İlk projeni eklemek/)).toBeTruthy();
  expect(screen.getByText("Açık görev yok.")).toBeTruthy();
  expect(screen.getAllByRole("img", { name: / · 0 görev$/ })).toHaveLength(7);
  await user.click(screen.getByRole("button", { name: "Yeni proje" }));
  expect(screen.getByRole("dialog", { name: "Yeni proje" })).toBeTruthy();
});

test("Today's final tick updates both tiles and can be undone", async () => {
  const start: Snapshot = { ...demo, today: { ...emptyGroups, starred: [4] }, next_deadline: null };
  snapshot.mockResolvedValue(start);
  const user = await home();
  expect(screen.getByText("Yaklaşan son tarih yok")).toBeTruthy();
  const name = "Portfolyoyu yükle";
  snapshot.mockResolvedValue({ ...start, today: emptyGroups, starred_done_today: 1, done_today: [4], done_by_day: [2, 0, 0, 1, 0, 0, 1],
    tasks: demo.tasks.map(t => t.id === 4 ? { ...t, done_at: "2027-01-04T10:00:00Z" } : t) });
  await user.click(screen.getByRole("checkbox", { name }));
  expect(screen.getByRole("heading", { name: "Bugün tamam, eline sağlık" })).toBeTruthy();
  expect(screen.getByRole("img", { name: "Bugün tamamlanan görevler 1/1" }).dataset.celebrating).toBe("true");
  expect(document.querySelector(".confetti")?.innerHTML).not.toContain("--today-stripe");
  const week = within(screen.getByRole("heading", { name: "Son 7 günde biten" }).closest("section")!);
  expect(week.getByText("4")).toBeTruthy();
  expect(week.getByRole("img", { name: "4 Oca 2027 · 1 görev" }).textContent).toBe("Pzt");
  expect(screen.getByRole("tab", { name: "Bugün 0", selected: true })).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: "Biten 1" }));
  snapshot.mockResolvedValue(start);
  await user.click(screen.getByRole("checkbox", { name, checked: true }));
  expect(apply).toHaveBeenLastCalledWith({ type: "set_task_done", id: 4, done: false });
  expect(screen.getByRole("tab", { name: "Biten 0", selected: true })).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: "Bugün 1" }));
  expect(screen.getByRole("checkbox", { name, checked: false })).toBeTruthy();
  expect(week.getByText("0")).toBeTruthy();
});

test("Done shows every completion in order and Today offers Upcoming when empty", async () => {
  snapshot.mockResolvedValue({ ...demo, today: { ...emptyGroups, upcoming: [6] }, done_today: [5, 4, 3, 1], done_by_day: [0, 0, 0, 0, 0, 0, 4],
    tasks: demo.tasks.map(t => [5, 4, 3, 1].includes(t.id) ? { ...t, done_at: "2027-01-04T10:00:00Z" } : t) });
  const user = await home();
  expect(screen.queryByRole("checkbox")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Yaklaşanları göster" }));
  expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Yaklaşan 1", selected: true }));
  expect(screen.getAllByRole("checkbox", { checked: false })).toHaveLength(1);
  await user.keyboard("{ArrowRight}");
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Biten 4", selected: true })));
  expect(screen.getAllByRole("checkbox", { checked: true }).map(box => box.getAttribute("aria-label")))
    .toEqual([5, 4, 3, 1].map(id => demo.tasks.find(t => t.id === id)!.title));
  await user.keyboard("{ArrowRight}");
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Bugün 0", selected: true })));
});

test("the countdown says today when the deadline falls on the current local date", async () => {
  snapshot.mockResolvedValue({ ...demo, projects: demo.projects.map(p => p.id !== 2 ? p : {
    ...p, days_left: 0, deadlines: [{ ...p.deadlines[0]!, date: demo.local_date, days_left: 0 }],
  }) });
  await home();
  const next = screen.getByRole("button", { name: /Etkileşim Tasarımı.*Doğrulanmadı.*Bugün/ });
  expect(next.textContent).not.toContain("0 gün kaldı");
});

test("finishing the last shared document celebrates once, not on load, refresh or return", async () => {
  const with_ = (open: number[]): Snapshot => ({ ...demo, tasks: demo.tasks.map(t =>
    ({ ...t, done_at: open.includes(t.id) ? null : "2027-01-04T10:00:00Z" })) });
  const last = demo.tasks.find(t => t.project_ids.length > 1)!;
  const band = () => document.querySelector(".document-summary")!;
  snapshot.mockResolvedValue(with_([]));
  const user = await home();
  await user.click(screen.getByRole("button", { name: "Ortak belgeler" }));
  expect(screen.getByRole("heading", { name: "Tüm ortak belgeler hazır!" })).toBeTruthy();
  expect(band().hasAttribute("data-celebrating")).toBe(false);

  snapshot.mockResolvedValue(with_([last.id]));
  window.dispatchEvent(new Event("focus"));
  const box = await screen.findByRole("checkbox", { name: last.title, checked: false });
  snapshot.mockResolvedValue(with_([]));
  await user.click(box);
  expect(await screen.findByText(`${last.project_ids.length} projenin ihtiyacı tek seferde tamam`)).toBeTruthy();
  expect(band().hasAttribute("data-celebrating")).toBe(true);
  await waitFor(() => expect(band().hasAttribute("data-celebrating")).toBe(false), { timeout: 2000 });

  snapshot.mockResolvedValue(with_([last.id]));
  window.dispatchEvent(new Event("focus"));
  await screen.findByRole("checkbox", { name: last.title, checked: false });
  snapshot.mockResolvedValue(with_([]));
  window.dispatchEvent(new Event("focus"));
  await screen.findByRole("heading", { name: "Tüm ortak belgeler hazır!" });
  expect(band().hasAttribute("data-celebrating")).toBe(false);
});

test("the countdown tile summarizes stages once every project is finished", async () => {
  snapshot.mockResolvedValue({ ...demo, next_deadline: null,
    projects: demo.projects.map(p => ({ ...p, health: "done" as const })) });
  await home();
  expect(screen.getByRole("heading", { name: "Bekleyen projen yok" })).toBeTruthy();
  expect(screen.getByText(`${demo.projects.length} projenin hepsi tamamlanmış bir aşamada.`)).toBeTruthy();
});

test("the timeline names later deadlines and explains its marks", async () => {
  const [first, ...rest] = demo.projects;
  const later = { ...first!.deadlines[0]!, id: 99, label: "Referans mektupları", date: "2027-02-01", local: null, days_left: 28, passed: false };
  const main = { ...later, id: 98, label: "Başvuru", date: "2027-01-10", days_left: 6 };
  snapshot.mockResolvedValue({ ...demo, projects: [{ ...first!, health: "on_track", days_left: 6, deadlines: [main, later] }, ...rest] });
  await home();
  expect(screen.getByRole("img", { name: "Referans mektupları · 1 Şub 2027" }).textContent).toBe("Referans mektupları · 1 Şub");
  expect(screen.getByText("Projenin sonraki son tarihleri")).toBeTruthy();
});

test("discard returns to the editor and reverting text allows immediate dismissal", async () => {
  const user = await home();
  await user.click(screen.getByRole("button", { name: "Yeni proje" }));
  const input = screen.getByLabelText("Proje adı");
  await user.type(input, "Test");
  await user.keyboard("{Escape}");
  expect(screen.getByRole("alertdialog", { name: "Yazdıkların silinsin mi?" })).toBeTruthy();
  await user.click(screen.getByText("Düzenlemeye dön"));
  await waitFor(() => expect(document.activeElement).toBe(input));
  expect(input).toHaveProperty("value", "Test");
  await user.clear(input);
  await user.click(screen.getByText("Vazgeç"));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test.each(["date", "priority", "linked", "note"])("task dismissal checks changed %s", async kind => {
  const user = await detail();
  await user.click(screen.getByRole("button", { name: "Transkripti talep et kaydını düzenle" }));
  if (kind === "date") await user.click(screen.getByRole("button", { name: "Bitiş tarihi alanını temizle" }));
  if (kind === "priority") {
    await user.click(screen.getByRole("combobox", { name: "Öncelik" }));
    await user.click(screen.getByRole("option", { name: "Düşük" }));
  }
  if (kind === "linked") await user.click(screen.getByRole("checkbox", { name: /Dijital Medya/ }));
  if (kind === "note") {
    await user.type(screen.getByLabelText("Veri Bilimi için not"), "Test");
    await user.type(screen.getByLabelText("Proje ara"), "Dijital");
  }
  await user.click(screen.getByText("Vazgeç"));
  await user.click(within(screen.getByRole("alertdialog")).getByText("Sil"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(apply).not.toHaveBeenCalled();
});

test("outside dismissal checks the area name and duplicate names have a specific error", async () => {
  const user = await home();
  await user.click(screen.getByRole("button", { name: "Alanları yönet" }));
  await user.click(screen.getByText("Yeni alan"));
  await user.type(screen.getByLabelText("Alan adı"), "Yüksek Lisans");
  apply.mockRejectedValueOnce({ code: "duplicate_name" });
  await user.click(screen.getByText("Oluştur"));
  expect(await screen.findByText("Bu adla bir alan zaten var.")).toBeTruthy();
  await user.click(document.querySelector<HTMLElement>('[data-slot="dialog-overlay"]')!);
  await user.click(screen.getByText("Düzenlemeye dön"));
  expect(screen.getByLabelText("Alan adı")).toHaveProperty("value", "Yüksek Lisans");
});

test.each(["stage", "field"])("a changed %s checkbox alone needs confirmation", async kind => {
  const user = kind === "stage" ? await board(true) : await home();
  for (const name of kind === "stage" ? ["Aşamaları yönet", "Aşama ekle"] :
    ["Alanları yönet", "Yüksek Lisans bilgileri", "Bilgi alanı ekle"]) {
    await user.click(screen.getByRole("button", { name }));
  }
  await user.click(screen.getByRole("checkbox", { name: kind === "stage" ? "Kapalı aşama" : "Renkli etiket" }));
  await user.keyboard("{Escape}");
  expect(screen.getByRole("alertdialog", { name: "Yazdıkların silinsin mi?" })).toBeTruthy();
});

test("deletion offers its token for eight seconds and never animates completion", async () => {
  const user = await detail();
  const success = vi.spyOn(toast, "success");
  await user.click(screen.getByRole("button", { name: "Transkripti talep et kaydını sil" }));
  apply.mockResolvedValueOnce(42);
  snapshot.mockResolvedValue({ ...demo, today: { ...demo.today, due_today: [] }, tasks: demo.tasks.slice(1),
    projects: demo.projects.map(p => ({ ...p, tasks: p.tasks.filter(link => link.task_id !== 1),
      next_task: p.next_task === 1 ? null : p.next_task })) });
  await user.click(within(screen.getByRole("alertdialog")).getByText("Sil"));
  expect(success).toHaveBeenCalledWith(expect.stringContaining("Transkripti talep et"), expect.objectContaining({ duration: 8000 }));
  expect(document.querySelector("[data-finishing]")).toBeNull();
  const action = success.mock.calls[0]![1]?.action;
  if (!action || typeof action !== "object" || !("onClick" in action)) throw new Error("Missing undo");
  expect(action.label).toBe("Geri al");
  await act(async () => { action.onClick({} as React.MouseEvent<HTMLButtonElement>); });
  expect(apply).toHaveBeenLastCalledWith({ type: "undo_delete", token: 42 });
  expect(document.querySelector("[data-celebrating]")).toBeNull();
});

test("finishing a shared task offers a single undo action", async () => {
  const user = await home();
  const success = vi.spyOn(toast, "success");
  await user.click(screen.getByRole("checkbox", { name: "Transkripti talep et" }));
  expect(success).toHaveBeenCalledTimes(1);
  expect(success).toHaveBeenCalledWith(expect.stringContaining("4 projenin ihtiyacı"), expect.objectContaining({ duration: 8000 }));
  const action = success.mock.calls[0]![1]?.action;
  if (!action || typeof action !== "object" || !("onClick" in action)) throw new Error("Missing undo");
  expect(action.label).toBe("Geri al");
  await act(async () => { action.onClick({} as React.MouseEvent<HTMLButtonElement>); });
  expect(apply).toHaveBeenLastCalledWith({ type: "set_task_done", id: 1, done: false });
});

test("star moves a task without completion, folding preserves counts and survives remount", async () => {
  localStorage.setItem("pimp.settings", JSON.stringify({ folded: "overdue" }));
  const user = await home();
  expect(screen.queryByRole("img", { name: /Bugün tamamlanan/ })).toBeNull();
  snapshot.mockResolvedValue({ ...demo, today: { ...demo.today, overdue: [], starred: [4] },
    tasks: demo.tasks.map(t => t.id === 4 ? { ...t, starred: true } : t) });
  await user.click(screen.getByRole("button", { name: "Bugün için seç Portfolyoyu yükle", pressed: false }));
  expect(apply).toHaveBeenCalledWith({ type: "set_task_starred", id: 4, starred: true });
  expect(document.querySelector("[data-finishing]")).toBeNull();
  expect(screen.getByRole("button", { name: "Seçimi kaldır Portfolyoyu yükle", pressed: true })).toBeTruthy();
  const name = "Bugün için seçtiklerin 1";
  await user.click(screen.getByRole("button", { name, expanded: true }));
  expect(screen.getByRole("button", { name: "Bugün" }).textContent).toContain("2");
  expect(screen.getByRole("img", { name: "Bugün tamamlanan görevler 0/1" })).toBeTruthy();
  expect(document.querySelector("[data-finishing], [data-celebrating]")).toBeNull();
  cleanup();
  await home();
  expect(screen.queryByRole("checkbox", { name: "Portfolyoyu yükle" })).toBeNull();
  await user.click(screen.getByRole("button", { name, expanded: false }));
  expect(screen.getByRole("checkbox", { name: "Portfolyoyu yükle" })).toBeTruthy();
});

test("multiple late projects open the late filter across areas once, keeping the chosen area", async () => {
  const second = { id: 2, name: "İkinci alan", fields: [], stages: [{ id: 5, name: "İlk", closed: false }] };
  snapshot.mockResolvedValue({ ...demo, areas: [...demo.areas, second],
    projects: demo.projects.map(p => p.id > 5 ? p : { ...p, health: "late", ...p.id === 1 && { area_id: 2, stage_id: 5, values: [] } }) });
  localStorage.setItem("pimp.settings", '{"area":2}');
  const user = await home();
  await user.click(screen.getByRole("button", { name: "5 gecikmiş proje" }));
  expect(screen.getByRole("heading", { name: "Tüm alanlar" })).toBeTruthy();
  expect(screen.getByRole("button", { name: /Gecikmiş 5/, pressed: true })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Projeler" }));
  expect(screen.getByRole("heading", { name: "İkinci alan", level: 1 })).toBeTruthy();
});

test("the page title chooses the area, remembers it and falls back when it is gone", async () => {
  const second = { id: 2, name: "İkinci alan", fields: [], stages: [{ id: 5, name: "İlk", closed: false }] };
  const two = { ...demo, areas: [...demo.areas, second], projects: demo.projects.map(p => p.id === 2 ? { ...p, area_id: 2, stage_id: 5, values: [] } : p) };
  snapshot.mockResolvedValue(two);
  localStorage.setItem("pimp.settings", '{"area":{"bad":1}}');
  const user = await projectPage();
  expect(screen.getByRole("heading", { name: "Yüksek Lisans", level: 1 })).toBeTruthy();
  expect(areaButton("Yüksek Lisans").getAttribute("aria-current")).toBe("true");
  await user.click(screen.getByRole("button", { name: /^Gecikmiş 1/ }));
  await pickArea(user, /^İkinci alan/);
  // The late filter would leave the new area empty, so it goes away.
  expect(screen.getByRole("button", { name: /^Tümü 1/, pressed: true })).toBeTruthy();
  expect(areaButton("İkinci alan").getAttribute("aria-current")).toBe("true");
  await user.click(screen.getByRole("button", { name: "Bugün" }));
  expect(areaButton("İkinci alan").getAttribute("aria-current")).toBeNull();
  cleanup();
  await projectPage();
  expect(screen.getByRole("heading", { name: "İkinci alan", level: 1 })).toBeTruthy();
  cleanup();
  snapshot.mockResolvedValue(demo);
  await projectPage();
  expect(screen.getByRole("heading", { name: "Yüksek Lisans", level: 1 })).toBeTruthy();
  await user.click(within(screen.getByRole("heading", { level: 1 })).getByRole("button"));
  expect(screen.queryByRole("menuitemradio", { name: /^Tüm alanlar/ })).toBeNull();
});

test.each([
  { area: 2, accepted: true, expected: undefined },
  { area: 2, accepted: false, expected: 2 },
  { area: "all", accepted: true, expected: "all" },
])("restore only forgets a missing area after success ($area, $accepted)", async ({ area, accepted, expected }) => {
  const second = { id: 2, name: "İkinci alan", fields: [], stages: [] };
  snapshot.mockResolvedValueOnce({ ...demo, areas: [...demo.areas, second] });
  backupStatus.mockResolvedValue({ backups: sampleBackups, last_failure: false });
  localStorage.setItem("pimp.settings", JSON.stringify({ area }));
  if (!accepted) restoreBackup.mockRejectedValueOnce({ code: "backup" });
  const user = await projectPage();
  await restoreFirstBackup(user);
  const notification = accepted ? "Yedek geri yüklendi." : "Yedekleme işlemi tamamlanamadı.";
  await screen.findAllByText(notification);
  expect(restoreBackup).toHaveBeenCalledTimes(1);
  expect(snapshot).toHaveBeenCalledTimes(accepted ? 2 : 1);
  expect(JSON.parse(localStorage.getItem("pimp.settings")!).area).toBe(expected);
});

test("overdue dates carry the late color in all task views and nearest deadline follows health", async () => {
  snapshot.mockResolvedValue({ ...demo, tasks: demo.tasks.map(t => t.id === 1 ? { ...t, due: "2027-01-01", overdue: true } : t) });
  const user = await home();
  const late = () => expect(screen.getByText("1 Oca 2027 · gecikti", { selector: ".late" })).toBeTruthy();
  late();
  await user.click(screen.getByRole("button", { name: "Ortak belgeler" }));
  const row = screen.getByRole("button", { name: /Transkripti talep et.*4 proje/ });
  expect(row.querySelector(".first-date.at_risk")).toBeTruthy();
  expect(within(row).getByText(/gecikti/).classList.contains("late")).toBe(true);
  await user.click(row);
  await user.click(screen.getByRole("button", { name: /Veri Bilimi/ }));
  expect(document.querySelector(".detail .late")?.textContent).toBeTruthy();
  expect(within(document.querySelector<HTMLElement>(".detail")!).getByText(/gecikti/).classList.contains("late")).toBe(true);
  await user.click(screen.getByRole("button", { name: "Bugün için seç Transkripti talep et" }));
  expect(apply).toHaveBeenCalledWith({ type: "set_task_starred", id: 1, starred: true });
});

test("starred tasks, completions and all upcoming tasks stay accessible on their own tabs", async () => {
  const starred = [1, 3, 4, 5, 6, 7];
  snapshot.mockResolvedValue({ ...demo, today: { ...emptyGroups, starred },
    tasks: demo.tasks.map(t => ({ ...t, starred: starred.includes(t.id) })), done_today: [2] });
  const user = await home();
  expect(screen.getAllByRole("checkbox", { checked: false })).toHaveLength(6);
  await user.click(screen.getByRole("tab", { name: "Biten 1" }));
  expect(screen.getByRole("checkbox", { checked: true })).toBeTruthy();
  expect(screen.queryByRole("checkbox", { checked: false })).toBeNull();
  await user.click(screen.getByRole("tab", { name: "Bugün 6" }));
  expect(screen.queryByRole("checkbox", { checked: true })).toBeNull();
  expect(screen.getAllByRole("checkbox", { checked: false })).toHaveLength(6);
  cleanup();
  snapshot.mockResolvedValue(demo);
  await home();
  expect(screen.queryByRole("checkbox", { name: "Dil koşullarını incele" })).toBeNull();
  await user.click(screen.getByRole("tab", { name: "Yaklaşan 4" }));
  expect(screen.getAllByRole("checkbox", { checked: false })).toHaveLength(4);
  expect(screen.getByRole("checkbox", { name: "Dil koşullarını incele" })).toBeTruthy();
});

test("unstarring the last open star does not celebrate or hide the remaining groups", async () => {
  const tasks = demo.tasks.map(t => ({ ...t, starred: t.id === 2 || t.id === 4 }));
  snapshot.mockResolvedValue({ ...demo, today: { ...demo.today, starred: [4], overdue: [] },
    tasks, starred_done_today: 1, done_today: [2] });
  const user = await home();
  snapshot.mockResolvedValue({ ...demo, tasks: tasks.map(t => ({ ...t, starred: t.id === 2 })),
    starred_done_today: 1, done_today: [2] });
  await user.click(screen.getByRole("button", { name: "Seçimi kaldır Portfolyoyu yükle" }));
  expect(screen.getByRole("heading", { name: "Bugün tamam, eline sağlık" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Gecikmiş 1" })).toBeTruthy();
  expect(document.querySelector("[data-celebrating], [data-finishing]")).toBeNull();
});

test("empty shared documents have no completion ring", async () => {
  snapshot.mockResolvedValue({ ...demo, projects: [], tasks: [], today: emptyGroups, next_deadline: null });
  const user = await home();
  await user.click(screen.getByRole("button", { name: "Ortak belgeler" }));
  expect(screen.queryByRole("img", { name: /Tamamlanan belgeler/ })).toBeNull();
});

test("Today preserves narrow reading order and the wide task panel spans both rows", async () => {
  await home();
  const tiles = document.querySelector(".today-tiles")!;
  expect([...tiles.children].map(tile => tile.className)).toEqual(["next-deadline", "panel today", "panel week"]);
  const css = readFileSync("src/screens/home/today.css", "utf8");
  expect(css).toContain("grid-template-rows: max-content 1fr");
  expect(css).toContain("grid-area: 1 / 2 / 3 / 3");
  const narrow = css.split("@container (width < 635px)")[1];
  expect(narrow).toContain("grid-template-columns: minmax(0, 1fr)");
  expect(narrow).toContain("grid-area: auto");
});

test("unchanged task values after toggling a project back close immediately", async () => {
  const user = await detail();
  await user.click(screen.getByRole("button", { name: "Transkripti talep et kaydını düzenle" }));
  const linked = screen.getByRole("checkbox", { name: /Veri Bilimi/ });
  await user.click(linked);
  await user.click(linked);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("quick entry retains failed input, then saves only to this project and stays focused", async () => {
  const user = await detail();
  const input = screen.getByPlaceholderText("Görev ekle, Enter'a bas");
  apply.mockRejectedValueOnce({ code: "invalid" });
  await user.type(input, "  Belge  {Enter}");
  expect(input).toHaveProperty("value", "  Belge  ");
  await user.keyboard("{Enter}");
  expect(apply).toHaveBeenCalledTimes(2);
  expect(apply).toHaveBeenLastCalledWith({ type: "save_task", id: null, priority: "normal",
    title: "Belge", notes: "", due: null, projects: [{ project_id: 1, note: "" }] });
  expect(input).toHaveProperty("value", "");
  expect(document.activeElement).toBe(input);
  await user.click(screen.getByText("Ayrıntılı ekle"));
  expect(screen.getByRole("dialog")).toBeTruthy();
});

test("unsaved quick entry follows its own project across panel changes", async () => {
  const user = await detail();
  const input = () => screen.getByPlaceholderText("Görev ekle, Enter'a bas");
  await user.type(input(), "Taslak");
  await user.click(screen.getByRole("button", { name: /^Yapay Zekâ,/ }));
  expect(input()).toHaveProperty("value", "");
  await user.click(screen.getByRole("button", { name: /^Veri Bilimi,/ }));
  expect(input()).toHaveProperty("value", "Taslak");
});

test("panel uses the list menu and offers only the completion stage supplied by the core", async () => {
  snapshot.mockResolvedValue({ ...demo, projects: demo.projects.map(p => p.id === 1 ?
    { ...p, tasks_done: p.tasks_total, completion_stage: 4 } : p) });
  const user = await detail();
  const panel = within(screen.getByLabelText("Proje ayrıntıları"));
  await user.click(panel.getByRole("button", { name: /Veri Bilimi aşaması/ }));
  await user.click(screen.getByRole("menuitemradio", { name: "Gönderildi" }));
  expect(apply).toHaveBeenCalledWith({ type: "move_project", id: 1, stage_id: 3, index: 0 });
  snapshot.mockResolvedValue(demo);
  await user.click(panel.getByText("“Sonuçlandı” aşamasına taşı"));
  expect(apply).toHaveBeenLastCalledWith({ type: "move_project", id: 1, stage_id: 4, index: 0 });
  expect(panel.queryByText(/aşamasına taşı/)).toBeNull();
});

test("search sorts tasks after pages and projects and chooses the first active link or first closed link", async () => {
  snapshot.mockResolvedValue({ ...demo, tasks: demo.tasks.map(t => t.id === 2 ?
    { ...t, title: "Proje son", project_ids: [8, 7] } : t.id === 3 ?
    { ...t, title: "Proje ilk", project_ids: [7, 3, 1] } : t) });
  const user = await home();
  await user.keyboard("{Control>}k{/Control}");
  const hits = screen.getAllByRole("option");
  expect(hits[0]?.textContent).toContain("Sayfa");
  expect(hits[5]?.textContent).toContain("Veri Bilimi");
  expect(hits[13]?.textContent).toContain("Görev");
  await user.keyboard("proje");
  expect(screen.getAllByRole("option").map(el => el.querySelector("strong")?.textContent))
    .toEqual(["Projeler", "Proje ilk", "Proje son"]);
  await user.click(screen.getByRole("option", { name: /Görev · Çevre Mühendisliği, Yapay Zekâ, Veri Bilimi/ }));
  expect(screen.getByRole("heading", { name: "Yapay Zekâ" })).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByText("Paneli kapat")));
  await user.keyboard("{Control>}k{/Control}proje son{Enter}");
  expect(screen.getByRole("heading", { name: "Mimarlık" })).toBeTruthy();
});

test("search returns to its origin or focuses the chosen page heading", async () => {
  const user = await home();
  const trigger = screen.getByRole("button", { name: "Ara" });
  await user.click(trigger);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  await user.keyboard("{Control>}k{/Control}projeler{Enter}");
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Yüksek Lisans", level: 1 })));
});

test("overlay panel isolates the page, cycles focus and allows search and dialogs", async () => {
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("1150"), addListener() {}, addEventListener() {}, removeEventListener() {} }));
  const user = await detail();
  expect(document.querySelectorAll(".rail[inert], main[inert]")).toHaveLength(2);
  const close = screen.getByText("Paneli kapat");
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(screen.getByText("Projeyi sil"));
  await user.tab();
  expect(document.activeElement).toBe(close);
  const input = screen.getByPlaceholderText("Görev ekle, Enter'a bas");
  await user.click(input);
  await user.keyboard("{Control>}k{/Control}{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(input));
  await user.click(screen.getByText("Projeyi düzenle"));
  expect(screen.getByRole("dialog")).toBeTruthy();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement?.closest(".project-panel")).toBeTruthy());
  await user.click(screen.getByText("Ayrıntılı ekle"));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement?.closest(".project-panel")).toBeTruthy());
  await user.click(close);
  expect(document.querySelector(".rail[inert], main[inert]")).toBeNull();
  expect(document.activeElement?.classList.contains("project-name")).toBe(true);
});

test("a project opened from calendar overflow retains panel focus", async () => {
  snapshot.mockResolvedValue({ ...demo, projects: demo.projects.map(p => p.id !== 2 ? p : {
    ...p, deadlines: Array.from({ length: 9 }, (_, i) => ({ ...p.deadlines[0]!, id: i + 100, label: "Belge " + i })),
  }) });
  const user = await board();
  await user.click(screen.getByRole("button", { name: /7 Oca 2027 · \+.* daha/ }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: /Belge 8/ }));
  await user.click(screen.getByText("Projeyi aç"));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByText("Paneli kapat")));
});

test("Welcome disables navigation and creates an editable general area", async () => {
  snapshot.mockResolvedValue({ ...demo, areas: [], projects: [], tasks: [], today: emptyGroups, next_deadline: null });
  const user = userEvent.setup();
  render(<App/>);
  const input = await screen.findByLabelText("Alan adı");
  expect(input).toHaveProperty("value", "Yüksek Lisans");
  expect(screen.getByRole("radio", { name: "Başvuru", checked: true })).toBeTruthy();
  for (const button of within(screen.getByLabelText("Ana menü")).getAllByRole("button")) {
    expect(button).toHaveProperty("disabled", button.getAttribute("aria-label") !== "Sohbet");
    expect(button.hasAttribute("aria-current")).toBe(false);
  }
  await user.keyboard("{Control>}k{/Control}");
  expect(screen.getByRole("option").textContent).toContain("Sohbet");
  await user.keyboard("{Escape}");
  await user.clear(input);
  await user.type(input, "Atölye");
  await user.click(screen.getByLabelText("Genel"));
  await user.click(screen.getByText("Atölye alanını oluştur"));
  expect(apply).toHaveBeenCalledWith({ type: "create_area", name: "Atölye", stages: [
    { name: "Yapılacak", closed: false }, { name: "Devam ediyor", closed: false }, { name: "Tamamlandı", closed: true },
  ] });
});

test("area changes clear unavailable health while keeping hide-done and distinguish empty areas", async () => {
  const second = { ...demo.areas[0]!, id: 2, name: "Diğer" };
  snapshot.mockResolvedValue({ ...demo, areas: [...demo.areas, second, { ...second, id: 3, name: "Boş" }],
    projects: demo.projects.map(p => p.id === 1 ? { ...p, area_id: 2 } : p) });
  const user = await projectPage();
  await user.click(screen.getByLabelText("Tamamlananları gizle"));
  await user.click(screen.getByRole("button", { name: /^Riskli/ }));
  await user.click(screen.getByRole("button", { name: "Diğer" }));
  expect(screen.getByRole("button", { name: /^Tümü/, pressed: true })).toBeTruthy();
  expect(screen.getByRole("checkbox", { name: "Tamamlananları gizle", checked: true })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: /^Riskli/ }));
  expect(screen.getByText("Bu filtrelere uygun proje yok.")).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Boş" }));
  for (const name of ["Liste", "Pano", "Takvim", "Çizelge"]) {
    await user.click(screen.getByRole("button", { name }));
    expect(screen.getByText("Bu alanda henüz proje yok.")).toBeTruthy();
    expect(screen.queryByText("Bu filtrelere uygun proje yok.")).toBeNull();
    expect(screen.getByRole("button", { name: "Yeni proje" })).toBeTruthy();
  }
});

test("closed projects omit next steps and late warnings, and nearby markers merge on resize", async () => {
  let resize = (_width: number) => {};
  vi.stubGlobal("ResizeObserver", class {
    constructor(private callback: (entries: unknown[]) => void) {}
    observe(node: Element) {
      if (node.matches(".weeks-axis")) resize = width => this.callback([{ contentRect: { width } }]);
    }
    unobserve() {}
    disconnect() {}
  });
  const later = demo.projects[2]!.deadlines[1]!;
  snapshot.mockResolvedValue({ ...demo, projects: demo.projects.map(p => p.id === 7 ? { ...p, next_task: 1 } :
    p.id === 3 ? { ...p, deadlines: [...p.deadlines, { ...later, id: 99, label: "Ek", days_left: 13, date: "2027-01-17" }] } : p) });
  const user = await projectPage();
  const row = screen.getByRole("button", { name: /^Çevre Mühendisliği,/ }).closest(".project-row")!;
  expect(row.querySelector(".next-step")?.textContent).toBe("");
  await user.click(screen.getByRole("button", { name: "Çizelge" }));
  expect(screen.getByRole("button", { name: /^Çevre Mühendisliği/ }).querySelector(".past")).toBeNull();
  act(() => resize(420));
  const marker = screen.getByRole("img", { name: /Referans · .*Ek ·/ });
  expect(marker.querySelector(".milestone")?.textContent).toBe("2");
  expect(marker.querySelector(".milestone-label")?.textContent).toBe(marker.title);
  act(() => resize(1000));
  expect(screen.queryByRole("img", { name: /Referans · .*Ek ·/ })).toBeNull();
  expect(screen.getByRole("img", { name: /^Ek ·/ })).toBeTruthy();
});

test("board lanes share the full width and scroll below their minimum", () => {
  const css = readFileSync("src/screens/board/board.css", "utf8");
  expect(css).toMatch(/\.lanes \{[^}]*overflow: auto; gap: 12px/);
  expect(css).toMatch(/\.lane \{ flex: 1 1 0; min-width: 250px/);
  expect(4 * 250 + 3 * 12).toBeLessThan(1400 - 216 - 40);
});

test("switching language translates an open session and its undo toast, then persists", async () => {
  const user = await projectPage();
  await user.click(areaButton("Yüksek Lisans"));
  await user.click(screen.getByRole("button", { name: /^Gecikmiş 1/ }));
  await user.click(screen.getByRole("button", { name: /^Veri Bilimi,/ }));
  const panel = screen.getByRole("complementary", { name: "Proje ayrıntıları" });
  const draft = within(panel).getByRole("textbox", { name: "Görev ekle, Enter'a bas" });
  await user.type(draft, "Özel taslak");
  await user.click(within(panel).getByRole("checkbox", { name: "Niyet mektubunu tamamla" }));
  await screen.findByText("Niyet mektubunu tamamla tamamlandı");

  expect(document.documentElement.lang).toBe("tr");
  await user.click(screen.getByRole("button", { name: "Ayarlar" }));
  const dialog = screen.getByRole("dialog", { name: "Ayarlar" });
  await user.click(screen.getByRole("tab", { name: "Dil" }));
  await user.click(within(dialog).getByRole("radio", { name: "English" }));
  expect(screen.getByRole("dialog", { name: "Settings" })).toBe(dialog);
  const language = within(dialog).getByRole("group", { name: "Language" });
  expect(within(language).getByRole("radio", { name: "Türkçe" })).toBeTruthy();
  expect(within(language).getByRole("radio", { name: "English", checked: true })).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: "Appearance" }));
  expect(within(dialog).getByRole("group", { name: "Theme" })).toBeTruthy();
  expect(document.documentElement.lang).toBe("en");
  expect(document.title).toBe("PIMP");
  expect(JSON.parse(localStorage.getItem("pimp.settings")!)).toMatchObject({ language: "en" });
  const notification = (await screen.findByText("Niyet mektubunu tamamla completed")).closest("li")!;
  expect(screen.queryByText("Niyet mektubunu tamamla tamamlandı")).toBeNull();

  await user.keyboard("{Escape}");
  expect(screen.getByRole("heading", { name: "Yüksek Lisans", level: 1 })).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Overdue 1/, pressed: true })).toBeTruthy();
  expect(screen.getByRole("complementary", { name: "Project details" })).toBe(panel);
  expect(within(panel).getByRole("textbox", { name: "Type a task and press Enter" })).toBe(draft);
  expect(draft).toHaveProperty("value", "Özel taslak");
  await user.click(within(notification).getByRole("button", { name: "Undo" }));
  expect(apply).toHaveBeenLastCalledWith({ type: "set_task_done", id: 3, done: false });

  cleanup();
  render(<App/>);
  await screen.findByRole("heading", { name: "Today", level: 1 });
  expect(document.documentElement.lang).toBe("en");
});

test("a write error arriving after a language switch uses the current language", async () => {
  const user = await home();
  let rejectWrite!: (error: unknown) => void;
  apply.mockImplementationOnce(() => new Promise((_, reject) => { rejectWrite = reject; }));
  await user.click(screen.getByRole("checkbox", { name: "Portfolyoyu yükle" }));
  await user.click(screen.getByRole("button", { name: "Ayarlar" }));
  await user.click(screen.getByRole("tab", { name: "Dil" }));
  await user.click(screen.getByRole("radio", { name: "English" }));
  await act(async () => { rejectWrite({ code: "storage", message: "Database error" }); });
  await screen.findByText("Could not access the database.");
});

test.each([null, 1, "EN", "en-GB", ["en"]])("invalid stored language %j falls back to Turkish", async language => {
  localStorage.setItem("pimp.settings", JSON.stringify({ language, theme: "dark" }));
  const user = await home();
  expect(document.documentElement.lang).toBe("tr");
  await user.click(screen.getByRole("button", { name: "Ayarlar" }));
  await user.click(screen.getByRole("tab", { name: "Dil" }));
  expect(screen.getByRole("radio", { name: "Türkçe", checked: true })).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: "Görünüm" }));
  expect(screen.getByRole("radio", { name: "Koyu", checked: true })).toBeTruthy();
});

const neutralDemo: Snapshot = {
  ...demo,
  areas: demo.areas.map(a => ({
    ...a, name: "Area A",
    stages: a.stages.map(s => ({ ...s, name: "Stage " + s.id })),
    fields: a.fields.map(f => ({ ...f, name: "Field " + f.id })),
  })),
  projects: demo.projects.map(p => ({
    ...p, name: "Project " + p.id,
    values: p.values.map(v => ({ ...v, value: "Value " + v.field_id })),
    notes: p.notes ? "Project note" : "",
    waiting: p.waiting ? "Reply from A" : "",
    deadlines: p.deadlines.map(d => ({ ...d, label: "Deadline " + d.id })),
    tasks: p.tasks.map(task => ({ ...task, note: task.note ? "Task note" : "" })),
    links: p.links.map(link => ({ ...link, title: "Link " + link.id })),
  })),
  tasks: demo.tasks.map(task => ({ ...task, title: "Task " + task.id })),
  done_by_day: [0, 0, 0, 0, 0, 1, 2],
};

function expectEnglish(root: HTMLElement) {
  const attributes = [...root.querySelectorAll("[aria-label], [aria-roledescription], [title], [placeholder]")]
    .flatMap(el => ["aria-label", "aria-roledescription", "title", "placeholder"].map(attr => el.getAttribute(attr) ?? ""));
  const text = [root.textContent, ...attributes].join(" ");
  expect(text).not.toMatch(/[çğıöşüİ]|\b(?:Bug[uü]n|Ara|Ayarlar|Alanlar|Sonraki|Tarih|g[oö]rev|proje|yok|Oca|Ocak|Pzt|Pazartesi|Liste|Pano|Takvim|Tamam|Geri al|Kapat|Kaydet|Vazgeç)\b/iu);
}

test("every page, project view and the date picker render in English", async () => {
  toast.dismiss();
  localStorage.setItem("pimp.settings", '{"language":"en"}');
  snapshot.mockResolvedValue(neutralDemo);
  const user = userEvent.setup();
  render(<App/>);
  await screen.findByRole("heading", { name: "Today", level: 1 });
  expect(screen.getByText("4 Jan 2027", { selector: "time" })).toBeTruthy();
  expect(screen.getByRole("img", { name: "3 Jan 2027 · 1 task" })).toBeTruthy();
  expect(screen.getByRole("img", { name: "4 Jan 2027 · 2 tasks" })).toBeTruthy();
  expectEnglish(document.body);

  await user.click(screen.getByRole("button", { name: "Projects" }));
  expect(screen.getByRole("heading", { level: 1, name: neutralDemo.areas[0]!.name })).toBeTruthy();
  expectEnglish(document.body);
  for (const view of ["Board", "Timeline", "Calendar"]) {
    await user.click(screen.getByRole("button", { name: view }));
    expectEnglish(document.body);
    if (view === "Timeline") {
      expect(screen.getAllByText("Deadline 4 · 15 Jan").length).toBeGreaterThan(0);
    }
  }
  const grid = screen.getByRole("grid", { name: "January 2027" });
  expect(within(grid).getAllByRole("columnheader")[0]?.textContent).toBe("Monday");
  await user.click(screen.getByRole("button", { name: "List" }));
  await user.click(screen.getByRole("button", { name: /^Project 2,/ }));
  expectEnglish(document.body);
  await user.click(screen.getByRole("button", { name: "Add deadline" }));
  await user.click(screen.getByRole("button", { name: "Date Choose a date" }));
  const picker = screen.getByRole("grid", { name: "January 2027" });
  expect(within(picker).getAllByRole("columnheader")[0]?.getAttribute("aria-label")).toBe("Monday");
  expect(within(picker).getByRole("button", { name: "Monday, 4 January 2027" })).toBeTruthy();
  expectEnglish(document.body);
  await user.keyboard("{Escape}{Escape}");

  await user.click(screen.getByRole("button", { name: "Shared documents" }));
  expect(screen.getByRole("heading", { name: "Shared documents" })).toBeTruthy();
  expectEnglish(document.body);
  await user.keyboard("{Control>}k{/Control}");
  expect(screen.getByRole("dialog", { name: "Search projects, tasks or pages" })).toBeTruthy();
  expectEnglish(document.body);
});

test("an untouched first area uses the new language and a typed name survives the switch", async () => {
  snapshot.mockResolvedValue({ ...neutralDemo, areas: [], projects: [], tasks: [], today: emptyGroups });
  const user = userEvent.setup();
  render(<App/>);
  const name = await screen.findByRole("textbox", { name: "Alan adı" });
  expect(name).toHaveProperty("value", "Yüksek Lisans");
  await user.click(screen.getByRole("button", { name: "Ayarlar" }));
  await user.click(screen.getByRole("tab", { name: "Dil" }));
  await user.click(screen.getByRole("radio", { name: "English" }));
  await user.keyboard("{Escape}");
  expect(screen.getByRole("textbox", { name: "Area name" })).toBe(name);
  expect(name).toHaveProperty("value", "Master’s");
  await user.clear(name);
  await user.type(name, "Kişisel Alan");
  await user.click(screen.getByRole("button", { name: "Settings" }));
  await user.click(screen.getByRole("tab", { name: "Language" }));
  await user.click(screen.getByRole("radio", { name: "Türkçe" }));
  await user.click(screen.getByRole("radio", { name: "English" }));
  await user.keyboard("{Escape}");
  expect(name).toHaveProperty("value", "Kişisel Alan");
  await user.click(screen.getByRole("button", { name: "Create Kişisel Alan area" }));
  expect(apply).toHaveBeenLastCalledWith({
    type: "create_area", name: "Kişisel Alan", stages: [
      { name: "Researching", closed: false }, { name: "Preparing", closed: false },
      { name: "Submitted", closed: true }, { name: "Decided", closed: true },
    ],
  });
  await user.click(screen.getByRole("radio", { name: "General" }));
  await user.click(screen.getByRole("button", { name: "Create Kişisel Alan area" }));
  expect(apply).toHaveBeenLastCalledWith({
    type: "create_area", name: "Kişisel Alan", stages: [
      { name: "To do", closed: false }, { name: "In progress", closed: false }, { name: "Done", closed: true },
    ],
  });
});

test("failed restore keeps undo usable", async () => {
  backupStatus.mockResolvedValue({ backups: sampleBackups, last_failure: false });
  restoreBackup.mockRejectedValueOnce({ code: "backup" });
  const user = await home();
  const success = vi.spyOn(toast, "success");
  const dismissed = vi.spyOn(toast, "dismiss");
  await user.click(screen.getByRole("checkbox", { name: "Transkripti talep et" }));
  const action = success.mock.calls[0]![1]?.action;
  if (!action || typeof action !== "object" || !("onClick" in action)) throw new Error("Missing undo");
  await restoreFirstBackup(user);
  expect(dismissed).not.toHaveBeenCalledWith(success.mock.results[0]!.value);
  await act(async () => action.onClick({} as React.MouseEvent<HTMLButtonElement>));
  expect(apply).toHaveBeenLastCalledWith({ type: "set_task_done", id: 1, done: false });
});

test("restore clears all quick drafts and keeps the surviving project open", async () => {
  backupStatus.mockResolvedValue({ backups: sampleBackups, last_failure: false });
  const user = await detail();
  const input = () => screen.getByPlaceholderText("Görev ekle, Enter'a bas");
  await user.type(input(), "First");
  await user.click(screen.getByRole("button", { name: /^Yapay Zekâ,/ }));
  await user.type(input(), "Second");
  await restoreFirstBackup(user);
  expect(screen.getByRole("heading", { name: "Yapay Zekâ" })).toBeTruthy();
  expect(input()).toHaveProperty("value", "");
  await user.click(screen.getByRole("button", { name: /^Veri Bilimi,/ }));
  expect(input()).toHaveProperty("value", "");
});

test("busy undo keeps the toast for a retry", async () => {
  const user = await home();
  const success = vi.spyOn(toast, "success");
  await user.click(screen.getByRole("checkbox", { name: "Transkripti talep et" }));
  const action = success.mock.calls[0]![1]?.action;
  if (!action || typeof action !== "object" || !("onClick" in action)) throw new Error("Missing undo");
  let finish!: () => void;
  apply.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(null); }));
  await user.click(screen.getByRole("button", { name: "Bugün için seç Portfolyoyu yükle" }));
  const preventDefault = vi.fn();
  action.onClick({ preventDefault } as unknown as React.MouseEvent<HTMLButtonElement>);
  expect(preventDefault).toHaveBeenCalledOnce();
  await act(async () => finish());
  await act(async () => action.onClick({} as React.MouseEvent<HTMLButtonElement>));
  expect(apply).toHaveBeenLastCalledWith({ type: "set_task_done", id: 1, done: false });
});

test("quick save clears the reopened panel input", async () => {
  const user = await detail();
  let finish!: () => void;
  apply.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(10); }));
  const input = () => screen.getByPlaceholderText("Görev ekle, Enter'a bas");
  await user.type(input(), "Example{Enter}");
  await user.click(screen.getByText("Paneli kapat"));
  await user.click(screen.getByRole("button", { name: /^Veri Bilimi,/ }));
  await act(async () => finish());
  expect(input()).toHaveProperty("value", "");
});

test("discard checks drafts in another area", async () => {
  snapshot.mockResolvedValue({ ...demo, areas: [...demo.areas, {
    id: 2, name: "Other", fields: [{ id: 3, name: "Label", colored: false }],
    stages: [{ id: 5, name: "First", closed: false }],
  }] });
  const user = await home();
  await user.click(screen.getByRole("button", { name: "Yeni proje" }));
  const choose = async (name: string) => {
    await user.click(screen.getByRole("combobox", { name: "Alan" }));
    await user.click(screen.getByRole("option", { name }));
  };
  await choose("Other");
  await user.type(screen.getByLabelText("Label"), "Draft");
  await choose("Yüksek Lisans");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("alertdialog")).toBeTruthy();
});

test.each(["area", "project"])("saving locks the %s form and failure preserves focus", async kind => {
  const user = await home();
  if (kind === "area") {
    await user.click(screen.getByRole("button", { name: "Alanları yönet" }));
    await user.click(screen.getByText("Yeni alan"));
  } else {
    await user.click(screen.getByRole("button", { name: "Yeni proje" }));
  }
  let fail!: () => void;
  apply.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject({ code: "storage" }); }));
  const input = screen.getByLabelText(kind === "area" ? "Alan adı" : "Proje adı");
  await user.type(input, "Draft{Enter}");
  expect(apply).toHaveBeenCalledTimes(1);
  await user.keyboard("extra");
  await act(async () => fail());
  expect(input).toHaveProperty("value", "Draft");
  expect(document.activeElement).toBe(input);
  await user.keyboard("s");
  expect(input).toHaveProperty("value", "Drafts");
});

test("a later field deletion dismisses the expired undo", async () => {
  const user = await detail();
  const success = vi.spyOn(toast, "success");
  const dismissed = vi.spyOn(toast, "dismiss");
  await user.click(screen.getByRole("button", { name: "Transkripti talep et kaydını sil" }));
  apply.mockResolvedValueOnce(42);
  await user.click(within(screen.getByRole("alertdialog")).getByText("Sil"));
  await user.click(screen.getByRole("button", { name: "Alanları yönet" }));
  await user.click(screen.getByRole("button", { name: "Yüksek Lisans bilgileri" }));
  await user.click(screen.getByRole("button", { name: "Ülke sil" }));
  await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Sil" }));
  expect(dismissed).toHaveBeenCalledWith(success.mock.results[0]!.value);
});

const editedProject = (changes: Partial<Snapshot["projects"][number]>): Snapshot =>
  ({ ...demo, projects: demo.projects.map(p => p.id === 1 ? { ...p, ...changes } : p) });

async function editProject() {
  const user = await detail();
  await user.click(screen.getByRole("button", { name: "Projeyi düzenle" }));
  return user;
}

async function assistants(entries: Change[] = demoHistory) {
  history.mockImplementation(async (limit, before) => entries.filter(c => !before || c.id < before).slice(0, limit));
  const user = await home();
  await user.click(screen.getByRole("button", { name: "Yapay zekâ" }));
  return user;
}

test("a save keeps an assistant's changes to fields the user did not touch", async () => {
  const user = await editProject();
  snapshot.mockResolvedValue(editedProject({ notes: "Codex notu", waiting: "Yanıt" }));
  const name = screen.getByLabelText("Proje adı");
  await user.clear(name);
  await user.type(name, "Yeni ad");
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({
    type: "save_project", id: 1, name: "Yeni ad", notes: "Codex notu", waiting: "Yanıt",
  }), demo.data_version);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a field changed on both sides asks first, and keeping mine checks once more", async () => {
  const user = await editProject();
  snapshot.mockResolvedValue(editedProject({ notes: "Codex notu" }));
  const notes = screen.getByLabelText("Notlar");
  await user.clear(notes);
  await user.type(notes, "Benim notum");
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  expect(apply).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain("Codex notu");

  // A second change arrives while the question is open.
  snapshot.mockResolvedValue(editedProject({ notes: "Daha yeni", waiting: "Yanıt" }));
  await user.click(screen.getByRole("button", { name: "Benimkini kaydet" }));
  expect(apply).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain("Daha yeni");
  await user.click(screen.getByRole("button", { name: "Benimkini kaydet" }));
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ notes: "Benim notum", waiting: "Yanıt" }), demo.data_version);
});

test("taking the newer value fills the form and saves without asking again", async () => {
  const user = await editProject();
  snapshot.mockResolvedValue(editedProject({ notes: "Codex notu" }));
  await user.type(screen.getByLabelText("Notlar"), " ek");
  await user.type(screen.getByLabelText("Proje adı"), " 2");
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  await user.click(screen.getByRole("button", { name: "Yeni hâlini al" }));
  expect(screen.getByLabelText("Notlar")).toHaveProperty("value", "Codex notu");
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ name: "Veri Bilimi 2", notes: "Codex notu" }), demo.data_version);
});

test("saving a removed item keeps the typed text", async () => {
  const user = await editProject();
  snapshot.mockResolvedValue({ ...demo, projects: demo.projects.filter(p => p.id !== 1) });
  await user.type(screen.getByLabelText("Notlar"), " ek");
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  expect(screen.getByRole("alert").textContent).toContain("artık mevcut değil");
  expect(screen.getByLabelText("Notlar")).toHaveProperty("value", expect.stringContaining(" ek"));
  expect(apply).not.toHaveBeenCalled();
});

test("a task save keeps a project link an assistant added", async () => {
  const task = demo.tasks.find(t => t.id === 4)!;
  const other = demo.projects.find(p => !task.project_ids.includes(p.id))!;
  const user = await detail(demo.projects.find(p => p.id === task.project_ids[0])!.name);
  await user.click(screen.getByRole("button", { name: `${task.title} kaydını düzenle` }));
  snapshot.mockResolvedValue({
    ...demo, tasks: demo.tasks.map(t => t.id === 4 ? { ...t, project_ids: [...t.project_ids, other.id] } : t),
    projects: demo.projects.map(p => p.id === other.id ? { ...p, tasks: [...p.tasks, { task_id: 4, note: "PDF" }] } : p),
  });
  await user.type(screen.getByLabelText("Görev adı"), " 2");
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  const action = apply.mock.calls[0]?.[0];
  expect(action).toMatchObject({ type: "save_task", id: 4, title: `${task.title} 2` });
  expect(action && "projects" in action && action.projects).toContainEqual({ project_id: other.id, note: "PDF" });
});

test("another program's write refreshes within seconds and announces new entries once", async () => {
  history.mockResolvedValue(demoHistory.slice(1));
  const info = vi.spyOn(toast, "info");
  await timedApp();
  await act(() => vi.advanceTimersByTimeAsync(4_000));
  expect(snapshot).toHaveBeenCalledTimes(1);
  history.mockResolvedValue(demoHistory);
  dataVersion.mockResolvedValue(2);
  snapshot.mockResolvedValue({ ...demo, data_version: 2 });
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(snapshot).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(snapshot).toHaveBeenCalledTimes(2);
  expect(info).toHaveBeenCalledTimes(1);
  expect(info.mock.calls[0]?.[0]).toBe("Codex 1 değişiklik yaptı");
});

test("a write made while a form is open appears after it closes", async () => {
  await timedApp();
  fireEvent.click(screen.getByRole("button", { name: "Ara" }));
  dataVersion.mockResolvedValue(2);
  await act(() => vi.advanceTimersByTimeAsync(6_000));
  expect(snapshot).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await act(() => vi.advanceTimersByTimeAsync(3_000));
  expect(snapshot).toHaveBeenCalledTimes(2);
});

test("the assistants page words each change and offers undo only when possible", async () => {
  const user = await assistants();
  const rows = (await screen.findByRole("heading", { name: "Yapay zekâ" })).closest("section")!;
  const [task, deadline, project, link] = within(rows).getAllByRole("listitem").map(el => el.textContent ?? "");
  expect(task).toContain("Codex “Transkripti talep et” görevini değiştirdi");
  expect(task).toContain("Yüksek");
  expect(deadline).toContain("Claude Code “Referans” son tarihini ekledi");
  expect(deadline).not.toContain("Hayır");
  expect(project).toContain("Sonradan değişti");
  expect(link).toContain("Geri alındı");
  const undo = within(rows).getAllByRole("button", { name: "Geri al" });
  expect(undo).toHaveLength(2);

  apply.mockRejectedValueOnce({ code: "changed_since" });
  const reads = history.mock.calls.length;
  await user.click(undo[0]!);
  expect(apply).toHaveBeenCalledWith({ type: "undo_change", id: 4 });
  expect(await screen.findByText("Bu kayıt sonradan değişti, geri alınamaz.")).toBeTruthy();
  await waitFor(() => expect(history.mock.calls.length).toBeGreaterThan(reads));

  await user.click(within(rows).getByRole("button", { name: "Veri Bilimi" }));
  expect(screen.getByRole("heading", { name: "Veri Bilimi" })).toBeTruthy();
});

test("the assistants page keeps older entries shown after a reload", async () => {
  const entries = Array.from({ length: 70 }, (_, i) => ({ ...demoHistory[0]!, id: 70 - i }));
  const user = await assistants(entries);
  const count = () => screen.getAllByRole("button", { name: "Geri al" }).length;
  await waitFor(() => expect(count()).toBe(50));
  await user.click(screen.getByRole("button", { name: "Daha fazla göster" }));
  await waitFor(() => expect(count()).toBe(70));
  await act(async () => { fireEvent.focus(window); });
  await waitFor(() => expect(history).toHaveBeenCalledWith(100, null));
  expect(count()).toBe(70);
});

test("the assistants page explains itself while empty", async () => {
  await assistants([]);
  expect(await screen.findByText("Henüz yapay zekâ değişikliği yok")).toBeTruthy();
});

test("a filtered board shows what is hidden and how to clear the filter", async () => {
  const user = await projectPage();
  await user.click(screen.getByRole("button", { name: "Pano" }));
  const stages = demo.areas[0]!.stages;
  const total = (id: number) => demo.projects.filter(p => p.stage_id === id).length;
  expect(screen.queryByText(/filtre nedeniyle gizli/)).toBeNull();
  await user.click(screen.getByRole("button", { name: /^Tamamlandı/ }));
  for (const stage of stages) {
    const shown = demo.projects.filter(p => p.stage_id === stage.id && p.health === "done").length;
    const lane = within(screen.getByRole("region", { name: stage.name }));
    if (shown < total(stage.id)) lane.getByLabelText(`${total(stage.id)} projeden ${shown} tanesi gösteriliyor`);
    expect(!!lane.queryByText(`${total(stage.id)} proje filtre nedeniyle gizli`)).toBe(!shown && total(stage.id) > 0);
  }
  expect(screen.getAllByText(/filtre nedeniyle gizli/).length).toBeGreaterThan(0);
  await user.click(screen.getByRole("button", { name: "Filtreyi temizle" }));
  expect(screen.queryByText(/filtre nedeniyle gizli/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Filtreyi temizle" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Tümü/ }));
});

test("safe saves silently retry a stale write with freshly merged values and version", async () => {
  const user = await editProject();
  const error = vi.spyOn(toast, "error");
  snapshot.mockResolvedValueOnce({ ...demo, data_version: 7 })
    .mockResolvedValue({ ...editedProject({ notes: "Yeni asistan notu" }), data_version: 8 });
  apply.mockRejectedValueOnce({ code: "stale" });
  await user.type(screen.getByLabelText("Proje adı"), " taslak");
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenNthCalledWith(1, expect.objectContaining({ name: "Veri Bilimi taslak" }), 7);
  expect(apply).toHaveBeenNthCalledWith(2, expect.objectContaining({
    name: "Veri Bilimi taslak", notes: "Yeni asistan notu",
  }), 8);
  expect(error).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a stale retry shows a new conflict and keeps the draft", async () => {
  const user = await editProject();
  const error = vi.spyOn(toast, "error");
  snapshot.mockResolvedValueOnce(demo).mockResolvedValue({ ...editedProject({ notes: "Asistanın notu" }), data_version: 2 });
  apply.mockRejectedValueOnce({ code: "stale" });
  const notes = screen.getByLabelText("Notlar");
  await user.clear(notes);
  await user.type(notes, "Benim notum");
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenCalledTimes(1);
  expect(error).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain("Asistanın notu");
  expect(notes).toHaveProperty("value", "Benim notum");
});

test("three stale retries exhaust the limit, show one error and keep the draft", async () => {
  const user = await editProject();
  const error = vi.spyOn(toast, "error");
  apply.mockRejectedValue({ code: "stale" });
  await user.type(screen.getByLabelText("Notlar"), " Taslak");
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenCalledTimes(4);
  expect(error).toHaveBeenCalledExactlyOnceWith("Kaydederken veriler değişti. Tekrar dene.");
  expect(screen.getByLabelText("Notlar")).toHaveProperty("value", expect.stringContaining(" Taslak"));
});

const withoutTask = (id: number): Snapshot => ({
  ...demo,
  data_version: 3,
  today: { ...demo.today, due_today: demo.today.due_today.filter(task => task !== id) },
  tasks: demo.tasks.filter(task => task.id !== id),
  projects: demo.projects.map(p => ({ ...p, tasks: p.tasks.filter(link => link.task_id !== id) })),
});

test("a document draft survives search, completion and deletion of its task", async () => {
  await timedApp();
  fireEvent.click(screen.getByRole("button", { name: "Ortak belgeler" }));
  const search = screen.getByRole("searchbox", { name: "Ortak belgelerde ara" });
  fireEvent.click(screen.getByRole("button", { name: "Transkripti talep et düzenle" }));
  const notes = screen.getByLabelText("Notlar");
  fireEvent.change(notes, { target: { value: "Taslak metin" } });
  fireEvent.change(search, { target: { value: "eşleşme yok" } });
  expect(screen.getByLabelText("Notlar")).toBe(notes);
  fireEvent.change(search, { target: { value: "" } });

  dataVersion.mockResolvedValue(2);
  snapshot.mockResolvedValue({
    ...demo, data_version: 2,
    tasks: demo.tasks.map(task => task.id === 1 ? { ...task, done_at: "2027-01-04T10:00:00Z" } : task),
  });
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(screen.getByLabelText("Notlar")).toBe(notes);

  dataVersion.mockResolvedValue(3);
  snapshot.mockResolvedValue(withoutTask(1));
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(screen.getByLabelText("Notlar")).toBe(notes);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Kaydet" })); });
  expect(screen.getByRole("alert").textContent).toContain("artık mevcut değil");
  expect(notes).toHaveProperty("value", "Taslak metin");
  expect(apply).not.toHaveBeenCalled();
});

test("a detail form keeps the opening record after it disappears from the panel", async () => {
  await timedApp();
  fireEvent.click(screen.getByRole("button", { name: "Projeler" }));
  fireEvent.click(within(screen.getByRole("list", { name: "Projeler" })).getByText("Veri Bilimi"));
  fireEvent.click(screen.getByRole("button", { name: "Transkripti talep et kaydını düzenle" }));
  const notes = screen.getByLabelText("Notlar");
  fireEvent.change(notes, { target: { value: "Silinmesin" } });
  dataVersion.mockResolvedValue(3);
  snapshot.mockResolvedValue(withoutTask(1));
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Kaydet" })); });
  expect(screen.getByRole("alert").textContent).toContain("artık mevcut değil");
  expect(notes).toHaveProperty("value", "Silinmesin");
  expect(apply).not.toHaveBeenCalled();
});

const editedDeadline = (changes: Partial<Snapshot["projects"][number]["deadlines"][number]>) =>
  editedProject({ deadlines: demo.projects[0]!.deadlines.map(d => ({ ...d, ...changes })) });

test.each([true, false])("verification stays with the accepted deadline moment (user verified: %s)", async userVerified => {
  snapshot.mockResolvedValue(editedDeadline({ verified: false }));
  const user = await detail();
  await user.click(screen.getByRole("button", { name: "Başvuru kaydını düzenle" }));
  const checkbox = screen.getByRole("checkbox", { name: "Tarih doğrulandı" });
  if (userVerified) {
    await user.click(checkbox);
    snapshot.mockResolvedValue(editedDeadline({ date: "2027-01-14", verified: false }));
  } else {
    await user.click(screen.getByRole("button", { name: /^Tarih / }));
    await user.keyboard("{ArrowRight}{Enter}");
    snapshot.mockResolvedValue(editedDeadline({ verified: true }));
  }
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  expect(apply).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain("Tarih doğrulandı");
  await user.click(screen.getByRole("button", { name: "Yeni hâlini al" }));
  expect(checkbox.getAttribute("aria-checked")).toBe(String(!userVerified));
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({
    date: userVerified ? "2027-01-14" : "2027-01-02", verified: !userVerified,
  }), demo.data_version);
});

test("editing a deadline label keeps the stored fractional seconds", async () => {
  snapshot.mockResolvedValue(editedDeadline({ time: "16:00:23.123456" }));
  const user = await detail();
  await user.click(screen.getByRole("button", { name: "Başvuru kaydını düzenle" }));
  await user.type(screen.getByLabelText("Başlık"), " ek");
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ time: "16:00:23.123456" }), demo.data_version);
});

test("unformattable dates are shown as raw text", async () => {
  snapshot.mockResolvedValue({
    ...demo, tasks: demo.tasks.map(task => task.id === 1 ? { ...task, due: "+10000-01-01" } : task),
  });
  await home();
  expect(screen.getByText("+10000-01-01")).toBeTruthy();
});

test("history from the previous database is removed even when the restored history fails to load", async () => {
  backupStatus.mockResolvedValue({ backups: sampleBackups, last_failure: false });
  const user = await assistants();
  const page = screen.getByRole("heading", { name: "Yapay zekâ" }).closest("section")!;
  await within(page).findAllByRole("button", { name: "Geri al" });
  const historyReads = history.mock.calls.length;
  const snapshotReads = snapshot.mock.calls.length;
  history.mockRejectedValue(new Error("History unavailable"));
  await restoreFirstBackup(user);
  expect(await screen.findByText("Değişiklik geçmişi yüklenemedi.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Geri al" })).toBeNull();
  expect(history.mock.invocationCallOrder[historyReads]).toBeLessThan(snapshot.mock.invocationCallOrder[snapshotReads]!);
});

test("a late short history reload cannot undo pagination", async () => {
  const entries = Array.from({ length: 70 }, (_, i) => ({ ...demoHistory[0]!, id: 70 - i }));
  const user = await assistants(entries);
  const count = () => screen.getAllByRole("button", { name: "Geri al" }).length;
  await waitFor(() => expect(count()).toBe(50));
  let finish!: (entries: Change[]) => void;
  let firstPages = 0;
  history.mockImplementation((limit, before) =>
    limit === 50 && !before && ++firstPages === 2
      ? new Promise(resolve => { finish = resolve; })
      : Promise.resolve(entries.filter(c => !before || c.id < before).slice(0, limit)));
  await act(async () => { fireEvent.focus(window); });
  expect(finish).toBeTypeOf("function");
  await user.click(screen.getByRole("button", { name: "Daha fazla göster" }));
  await waitFor(() => expect(count()).toBe(70));
  await act(async () => { finish(entries.slice(0, 50)); });
  expect(count()).toBe(70);
});

test.each([true, false])("assistant undo dismisses the deletion offer only for creations (%s)", async created => {
  const user = await detail();
  const success = vi.spyOn(toast, "success");
  const dismiss = vi.spyOn(toast, "dismiss");
  apply.mockResolvedValueOnce(42);
  await user.click(screen.getByRole("button", { name: "Transkripti talep et kaydını sil" }));
  await user.click(within(screen.getByRole("alertdialog")).getByText("Sil"));
  const deletion = success.mock.results[0]!.value;
  history.mockResolvedValue([{ ...demoHistory[0]!, created }]);
  await user.click(screen.getByRole("button", { name: "Yapay zekâ" }));
  const row = (await screen.findByRole("heading", { name: "Yapay zekâ" })).closest("section")!;
  await user.click(await within(row).findByRole("button", { name: "Geri al" }));
  expect(dismiss.mock.calls.some(([id]) => id === deletion)).toBe(created);
});

test("a hold that starts during a poll leaves the version for the next poll", async () => {
  await timedApp();
  dataVersion.mockResolvedValue(2);
  let finish!: (data: Snapshot) => void;
  snapshot.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  fireEvent.click(screen.getByRole("button", { name: "Ara" }));
  const fresh = { ...demo, data_version: 2 };
  await act(async () => { finish(fresh); });
  expect(snapshot).toHaveBeenCalledTimes(2);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  snapshot.mockResolvedValue(fresh);
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(snapshot).toHaveBeenCalledTimes(3);
});

test("an app write that invalidates an unfinished history check leaves the assistant version pending", async () => {
  const info = vi.spyOn(toast, "info");
  await timedApp();
  const fresh = { ...demo, data_version: 2 };
  dataVersion.mockResolvedValue(2);
  snapshot.mockResolvedValue(fresh);
  let finish!: (changes: Change[]) => void;
  history.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  await act(async () => { fireEvent.click(screen.getByRole("checkbox", { name: "Portfolyoyu yükle" })); });
  await act(async () => { finish(demoHistory); });
  expect(info).not.toHaveBeenCalled();
  history.mockResolvedValue(demoHistory);
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(snapshot).toHaveBeenCalledTimes(4);
  expect(info).toHaveBeenCalledTimes(1);
});

test("startup reads history first and catches a change already in the initial snapshot", async () => {
  const info = vi.spyOn(toast, "info");
  dataVersion.mockResolvedValue(2);
  snapshot.mockResolvedValue({ ...demo, data_version: 2 });
  history.mockResolvedValueOnce([]).mockResolvedValue(demoHistory);
  await timedApp();
  expect(history.mock.invocationCallOrder[0]).toBeLessThan(snapshot.mock.invocationCallOrder[0]!);
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(snapshot).toHaveBeenCalledTimes(1);
  expect(info).toHaveBeenCalledTimes(1);
});

test("a board drop recalculates the position after a concurrent write", async () => {
  const user = await board(true);
  const card = within(screen.getByRole("region", { name: "Hazırlanıyor" }))
    .getByRole("button", { name: /Veri Bilimi/ });
  card.focus();
  await user.keyboard("[Space]{ArrowLeft}");
  const added = { ...demo.projects[0]!, id: 99, stage_id: 1, position: 0 };
  snapshot.mockResolvedValue({
    ...demo, data_version: 2,
    projects: [added, ...demo.projects.map(p => p.stage_id === 1 ? { ...p, position: p.position + 1 } : p)],
  });
  await user.keyboard("[Space]");
  expect(apply).toHaveBeenCalledWith({ type: "move_project", id: 1, stage_id: 1, index: 1 }, 2);
});

test("a new project draft survives its board lane leaving the screen", async () => {
  const second = { ...demo.areas[0]!, id: 2, name: "Diğer alan", stages: [{ id: 5, name: "Açık", closed: false }] };
  snapshot.mockResolvedValue({ ...demo, areas: [...demo.areas, second] });
  const user = await board(true);
  const filter = screen.getByRole("button", { name: "Diğer alan" });
  await user.click(within(screen.getByRole("region", { name: "Hazırlanıyor" })).getByRole("button", { name: /proje ekle/i }));
  const name = screen.getByLabelText("Proje adı");
  await user.type(name, "Pano taslağı");
  fireEvent.click(filter);
  expect(screen.getByLabelText("Proje adı")).toBe(name);
  expect(name).toHaveProperty("value", "Pano taslağı");
});

test("background refresh records the displayed snapshot version even if it is newer than the probe", async () => {
  await timedApp();
  dataVersion.mockResolvedValue(2);
  snapshot.mockResolvedValue({ ...demo, data_version: 3 });
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  dataVersion.mockResolvedValue(3);
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(snapshot).toHaveBeenCalledTimes(2);
});

test("below 840px the chat covers the project until collapsed and respects dialogs", async () => {
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: q.includes("1150") || q.includes("840"), addListener() {}, addEventListener() {}, removeEventListener() {},
  }));
  const user = await detail();
  await user.keyboard("{Control>}j{/Control}");
  expect(document.querySelector(".project-panel[inert]")).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByPlaceholderText("Sor ya da yaptır"));
  await user.keyboard("{Control>}k{/Control}");
  await screen.findByRole("dialog");
  await user.keyboard("{Escape}");
  expect(screen.getByRole("button", { name: "Sohbeti daralt" })).toBeTruthy();
  await user.keyboard("{Escape}");
  expect(document.querySelector(".project-panel[inert]")).toBeNull();
  expect(document.activeElement).toBe(screen.getByText("Paneli kapat"));
});

test.each([
  ["tr", null, "tr"],
  ["en-US", null, "en"],
  ["de-DE", null, "en"],
  ["en-US", '{"language":"tr"}', "tr"],
  ["tr-TR", '{"language":"en"}', "en"],
  ["en-US", '{"theme":"dark"}', "tr"],
])("on a %s system with settings %s the app starts in %s", (system, saved, expected) => {
  vi.spyOn(navigator, "language", "get").mockReturnValue(system);
  if (saved) localStorage.setItem("pimp.settings", saved);
  expect(readSettings().language).toBe(expected);
});

test("macOS shows Command shortcuts and exposes the Meta modifier to assistive technology", async () => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  await home();
  const menu = screen.getByRole("button", { name: "Menüyü daralt" });
  expect(menu.getAttribute("title")).toContain("⌘B");
  expect(menu.getAttribute("aria-keyshortcuts")).toBe("Meta+b");
  const search = screen.getByRole("button", { name: "Ara" });
  expect(within(search).getByText("⌘K")).toBeTruthy();
  expect(search.getAttribute("aria-keyshortcuts")).toBe("Meta+k");
  const chat = screen.getByRole("button", { name: "Sohbeti aç" });
  expect(chat.getAttribute("title")).toContain("⌘J");
  expect(chat.getAttribute("aria-keyshortcuts")).toBe("Meta+j");
});

test.each([0, 2, 30])("icon menu keeps navigation, focus and distinct area shortcuts with %i areas", async size => {
  const areas = Array.from({ length: size }, (_, i) => ({ ...demo.areas[0]!, id: i + 1, name: "Alan " + (i + 1) }));
  snapshot.mockResolvedValue(size ? { ...demo, areas } : { ...demo, areas, tasks: [], projects: [], today: emptyGroups });
  const user = userEvent.setup();
  render(<App/>);
  const toggle = await screen.findByRole("button", { name: "Menüyü daralt", expanded: true });
  const pages = within(screen.getByRole("navigation", { name: "Ana menü" })).getAllByRole("button");
  expect(pages).toHaveLength(5);
  for (const page of pages) expect(page.querySelector("svg")).toBeTruthy();
  await user.keyboard("{Control>}b{/Control}");
  expect(screen.getByRole("button", { name: "Menüyü genişlet", expanded: false })).toBe(toggle);
  expect(document.activeElement).toBe(toggle);
  expect(screen.getByRole("button", { name: "Ayarlar" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Ara" })).toBeTruthy();
  const buttons = within(screen.getByRole("navigation", { name: "Alanlar" })).queryAllByRole("button");
  expect(buttons).toHaveLength(size);
  expect(new Set(buttons.map(button => button.querySelector("i")!.textContent)).size).toBe(size);
  if (size) {
    await user.hover(pages[0]!);
    expect((await screen.findByRole("tooltip")).textContent).toBe("Bugün · 2");
    await user.unhover(pages[0]!);
    act(() => buttons.at(-1)!.focus());
    await waitFor(() => expect(screen.getByRole("tooltip").textContent).toBe("Alan " + size + " · 0"));
    await user.keyboard("{Enter}");
    expect(buttons.at(-1)?.getAttribute("aria-current")).toBe("true");
    expect(pages[1]!.getAttribute("aria-current")).toBe("page");
  }
  await user.click(screen.getByRole("button", { name: "Alanları yönet" }));
  expect(screen.getByRole("dialog", { name: "Alanları yönet" })).toBeTruthy();
  cleanup();
  render(<App/>);
  const saved = await screen.findByRole("button", { name: "Menüyü genişlet", expanded: false });
  await user.click(saved);
  expect(document.activeElement).toBe(saved);
  expect(saved.getAttribute("aria-expanded")).toBe("true");
});

test("a narrow workspace keeps both panel drafts through a menu toggle", async () => {
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("1150"), addListener() {}, addEventListener() {}, removeEventListener() {} }));
  localStorage.setItem("pimp.settings", '{"chatOpen":true,"theme":"black"}');
  const user = await detail();
  const project = screen.getByPlaceholderText("Görev ekle, Enter'a bas");
  const chat = screen.getByPlaceholderText("Sor ya da yaptır");
  await user.type(project, "Task draft");
  await user.type(chat, "Message draft");
  await user.keyboard("{Control>}b{/Control}");
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Menüyü genişlet" }));
  expect(screen.getByDisplayValue("Message draft")).toBe(chat);
  expect(screen.getByDisplayValue("Task draft")).toBe(project);
});

test("legacy folds stay on Today only, starring and finishing work from Upcoming", async () => {
  localStorage.setItem("pimp.settings", '{"folded":["overdue","upcoming","done_today","old"],"language":"en","theme":"dark"}');
  const user = userEvent.setup();
  render(<App/>);
  const folded = await screen.findByRole("button", { name: /Overdue 1/, expanded: false });
  await user.click(folded);
  expect(JSON.parse(localStorage.getItem("pimp.settings")!).folded).toEqual([]);
  await user.click(screen.getByRole("tab", { name: "Upcoming 4" }));
  const task = demo.tasks.find(t => t.id === 3)!;
  const starred = { ...demo, tasks: demo.tasks.map(t => t === task ? { ...t, starred: true } : t),
    today: { ...demo.today, starred: [3], upcoming: [5, 6, 7] } };
  snapshot.mockResolvedValue(starred);
  await user.click(screen.getByRole("button", { name: "Star " + task.title + " for today" }));
  expect(screen.getByRole("tab", { name: "Upcoming 3", selected: true })).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: task.title })).toBeNull();
  await user.click(screen.getByRole("tab", { name: "Today 3" }));
  expect(screen.getByRole("checkbox", { name: task.title })).toBeTruthy();
  await user.click(screen.getByRole("tab", { name: "Upcoming 3" }));
  const next = demo.tasks.find(t => t.id === 5)!;
  snapshot.mockResolvedValue({ ...starred, today: { ...starred.today, upcoming: [6, 7] }, done_today: [5],
    tasks: starred.tasks.map(t => t === next ? { ...t, done_at: "2027-01-04T10:00:00Z" } : t) });
  await user.click(screen.getByRole("checkbox", { name: next.title }));
  expect(screen.getByRole("tab", { name: "Upcoming 2", selected: true })).toBeTruthy();
  expect(apply).toHaveBeenLastCalledWith({ type: "set_task_done", id: 5, done: true });
  await user.click(screen.getByRole("tab", { name: "Done 1" }));
  expect(screen.getByRole("checkbox", { name: next.title, checked: true })).toBeTruthy();
});

test("first area keeps both inputs when an assistant creates another area", async () => {
  snapshot.mockResolvedValueOnce({ ...demo, areas: [], projects: [], tasks: [], today: emptyGroups, next_deadline: null });
  render(<App/>);
  fireEvent.change(await screen.findByLabelText("Alan adı"), { target: { value: "Draft" } });
  fireEvent.click(screen.getByLabelText("Genel"));
  await act(async () => { fireEvent.focus(window); });
  expect(screen.getByDisplayValue("Draft")).toBeTruthy();
  expect(screen.getByLabelText("Genel")).toHaveProperty("checked", true);
  fireEvent.click(screen.getByText("Draft alanını oluştur"));
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ name: "Draft" }));
});

test.each(["stage", "card"])("a pending %s reorder blocks pickup during the initial read", async kind => {
  const user = kind === "stage" ? (await moveStageUp()).user : await board(true);
  if (kind === "card") {
    screen.getByRole("button", { name: /Veri Bilimi/ }).focus();
    await user.keyboard("[Space]{ArrowLeft}");
  }
  let finish!: (data: Snapshot) => void;
  snapshot.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await user.keyboard("[Space]");
  const selector = kind === "stage" ? ".stage-handle" : ".board-card";
  const handle = document.querySelector<HTMLElement>(selector)!;
  expect(handle.getAttribute("aria-disabled")).toBe("true");
  handle.focus();
  await user.keyboard("[Space]");
  expect(document.querySelector("[data-dragging=true]")).toBeNull();
  await act(async () => finish(demo));
  expect(document.querySelector(selector)?.getAttribute("aria-disabled")).toBe("false");
});

const entry = { id: 11, text: "Kısa yaz", enabled: true, kind: "note", project_id: null, reason: null, decided_on: null } as const;

async function memoryPage() {
  const user = await home();
  await user.click(screen.getByRole("button", { name: "Ayarlar" }));
  await user.click(screen.getByRole("tab", { name: "Hafıza" }));
  return user;
}

test("memory groups, filters and counts only enabled characters, including reasons", async () => {
  memories.mockResolvedValue([
    { ...entry, project_id: 1, text: "İğ😀", kind: "decision", decided_on: "2027-01-04", reason: "Öğle" },
    { ...entry, project_id: 1, id: 12, text: "Kapalı", enabled: false },
    { ...entry, project_id: 2, id: 13, text: "Renk seç" }, entry,
  ]);
  const user = await memoryPage();
  const pane = within(screen.getByRole("tabpanel"));
  expect(pane.getAllByRole("heading", { level: 3 }).map(h => h.textContent)).toEqual(["Genel", "Etkileşim Tasarımı", "Veri Bilimi"]);
  expect(pane.getByText("7 / 4.000")).toBeTruthy();
  expect(pane.getByText("Öğle")).toBeTruthy();
  expect(pane.getByText("4 Oca 2027")).toBeTruthy();
  await user.click(pane.getByRole("combobox"));
  expect(screen.queryByRole("option", { name: "Mimarlık" })).toBeNull();
  await user.click(screen.getByRole("option", { name: "Veri Bilimi" }));
  expect(pane.queryByText("Kısa yaz")).toBeNull();
  expect(pane.getByRole("switch", { name: "Kapalı", checked: false })).toBeTruthy();
});

test("memory keeps the draft after both limits, guards dismissal and saves a dated decision", async () => {
  const user = await memoryPage();
  await user.click(screen.getByRole("button", { name: "Hafızaya ekle" }));
  const text = screen.getByLabelText("Metin");
  fireEvent.change(text, { target: { value: "  İ😀ş " } });
  await user.click(screen.getByRole("combobox", { name: "Tür" }));
  await user.click(screen.getByRole("option", { name: "Karar" }));
  await user.type(screen.getByLabelText("Gerekçe (isteğe bağlı)"), " Öç ");
  expect(screen.getByText("5 / 500")).toBeTruthy();
  await user.keyboard("{Escape}");
  await user.click(screen.getByText("Düzenlemeye dön"));
  for (const [code, message] of [["memory_too_long", "kısalt"], ["memory_list_full", "kapat veya sil"]] as const) {
    apply.mockRejectedValueOnce({ code });
    await user.click(screen.getByText("Kaydet"));
    expect(screen.getByRole("alert").textContent).toContain(message);
    expect((screen.getByLabelText("Metin") as HTMLTextAreaElement).value).toBe("  İ😀ş ");
  }
  await user.click(screen.getByText("Kaydet"));
  expect(apply).toHaveBeenLastCalledWith({ type: "save_memory", id: null, kind: "decision", project_id: null,
    text: "  İ😀ş ", reason: " Öç ", decided_on: demo.local_date }, demo.data_version);
});

test("a memory form saves after an unrelated change but not over a newer version of the entry", async () => {
  memories.mockResolvedValue([entry]);
  const user = await memoryPage();
  await user.click(await screen.findByRole("button", { name: "Kısa yaz kaydını düzenle" }));
  const text = screen.getByLabelText("Metin");
  fireEvent.change(text, { target: { value: "Kısa ve net yaz" } });
  memories.mockResolvedValue([{ ...entry, text: "Başka metin" }]);
  dataVersion.mockResolvedValue(demo.data_version + 1);
  apply.mockRejectedValueOnce({ code: "stale" });
  await user.click(screen.getByText("Kaydet"));
  expect((await screen.findByRole("alert")).textContent).toContain("veriler değişti");
  expect((text as HTMLTextAreaElement).value).toBe("Kısa ve net yaz");
  expect(apply).toHaveBeenCalledTimes(1);

  memories.mockResolvedValue([{ ...entry }]);
  apply.mockRejectedValueOnce({ code: "stale" });
  await user.click(screen.getByText("Kaydet"));
  await waitFor(() => expect(screen.queryByLabelText("Metin")).toBeNull());
  expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ text: "Kısa ve net yaz" }), demo.data_version + 1);
});

test("project memory presets its scope and edits a decision into a general note", async () => {
  memories.mockResolvedValue([entry, { ...entry, id: 12, project_id: 1, text: "Mavi", kind: "decision", reason: "Deniz", decided_on: demo.local_date }]);
  const user = await detail();
  expect(screen.queryByText(entry.text)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Hafızaya ekle" }));
  expect(screen.getByRole("combobox", { name: "Kapsam" }).textContent).toContain("Veri Bilimi");
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "Mavi kaydını düzenle" }));
  for (const [name, option] of [["Tür", "Not"], ["Kapsam", "Genel"]] as const) {
    await user.click(screen.getByRole("combobox", { name }));
    await user.click(screen.getByRole("option", { name: option }));
  }
  await user.click(screen.getByText("Kaydet"));
  expect(apply).toHaveBeenCalledWith({ type: "save_memory", id: 12, kind: "note", project_id: null,
    text: "Mavi", reason: null, decided_on: null }, demo.data_version);
});

test("memory switches, deletes and restores through guarded writes", async () => {
  memories.mockResolvedValue([entry]);
  const user = await memoryPage();
  memories.mockResolvedValue([{ ...entry, enabled: false }]);
  snapshot.mockResolvedValue({ ...demo });
  await user.click(screen.getByRole("switch"));
  expect(apply).toHaveBeenCalledWith({ type: "set_memory_enabled", id: 11, enabled: false }, demo.data_version);
  expect(await screen.findByRole("switch", { checked: false })).toBeTruthy();
  apply.mockRejectedValueOnce({ code: "memory_list_full" });
  await user.click(screen.getByRole("switch"));
  expect(screen.getByRole("alert").textContent).toContain("kapat veya sil");
  await user.click(screen.getByRole("button", { name: "Kısa yaz kaydını sil" }));
  memories.mockResolvedValue([]);
  snapshot.mockResolvedValue({ ...demo });
  apply.mockResolvedValueOnce(42);
  await user.click(within(screen.getByRole("alertdialog")).getByText("Sil"));
  expect(apply).toHaveBeenLastCalledWith({ type: "delete_memory", id: 11 }, demo.data_version);
  expect(await screen.findByText(/Henüz kayıt yok/)).toBeTruthy();
  memories.mockResolvedValue([entry]);
  snapshot.mockResolvedValue({ ...demo });
  const deletion = await screen.findByText("“Kısa yaz” silindi");
  await user.click(within(deletion.closest("li")!).getByRole("button", { name: "Geri al" }));
  expect(apply).toHaveBeenLastCalledWith({ type: "undo_delete", token: 42 });
  expect(await screen.findByRole("switch")).toBeTruthy();
});

test("memory follows project deletion and undo", async () => {
  const projectEntry = { ...entry, project_id: 1 };
  memories.mockResolvedValue([projectEntry]);
  const user = await detail();
  expect(await screen.findByRole("switch", { name: entry.text })).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Projeyi sil" }));
  apply.mockResolvedValueOnce(91);
  snapshot.mockResolvedValue({ ...demo, projects: demo.projects.slice(1) });
  memories.mockResolvedValue([]);
  await user.click(within(screen.getByRole("alertdialog")).getByText("Sil"));
  await user.click(screen.getByRole("button", { name: "Ayarlar" }));
  await user.click(screen.getByRole("tab", { name: "Hafıza" }));
  expect(await screen.findByText(/Henüz kayıt yok/)).toBeTruthy();
  await user.keyboard("{Escape}");
  snapshot.mockResolvedValue(demo);
  memories.mockResolvedValue([projectEntry]);
  const deletion = await screen.findByText("“Veri Bilimi” silindi");
  await user.click(within(deletion.closest("li")!).getByRole("button", { name: "Geri al" }));
  expect(apply).toHaveBeenLastCalledWith({ type: "undo_delete", token: 91 });
  await user.click(screen.getByRole("button", { name: "Ayarlar" }));
  await user.click(screen.getByRole("tab", { name: "Hafıza" }));
  expect(await screen.findByRole("switch", { name: entry.text })).toBeTruthy();
});

test("memory ignores late reads after snapshot refreshes", async () => {
  let finish!: (rows: typeof entry[]) => void;
  memories.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await memoryPage();
  const refresh = async (data: Snapshot, rows: Awaited<ReturnType<Api["memories"]>>) => {
    snapshot.mockResolvedValue(data);
    memories.mockResolvedValue(rows);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
  };
  await refresh({ ...demo, projects: demo.projects.slice(1) }, []);
  expect(screen.getByText(/Henüz kayıt yok/)).toBeTruthy();
  await refresh(demo, [{ ...entry, project_id: 1, text: "Geri geldi" }]);
  await act(async () => finish([entry]));
  expect(screen.getByText("Geri geldi")).toBeTruthy();
  expect(screen.queryByText(entry.text)).toBeNull();
});
