import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { loadApi, type Api } from "./lib/api";
import { demo } from "./lib/demo";
import type { Snapshot } from "./lib/model";

vi.mock("./lib/api", () => ({ loadApi: vi.fn() }));

const apply = vi.fn<Api["apply"]>();
const snapshot = vi.fn<Api["snapshot"]>();

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addListener() {}, addEventListener() {}, removeEventListener() {} }));
  apply.mockReset().mockResolvedValue(null);
  snapshot.mockReset().mockResolvedValue(demo);
  vi.mocked(loadApi).mockResolvedValue({ apply, snapshot });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function home() {
  const user = userEvent.setup();
  render(<App/>);
  await screen.findByRole("heading", { name: "Genel durum" });
  return user;
}

async function detail(name = "Veri Bilimi") {
  const user = await home();
  await user.click(screen.getByText(name));
  await screen.findByRole("heading", { name });
  return user;
}

test("health and area filters preserve the core order", async () => {
  const first = demo.areas[0]!;
  snapshot.mockResolvedValue({
    ...demo, areas: [first, { id: 2, name: "İkinci alan", stages: [{ id: 5, name: "İlk", closed: false }] }],
    projects: demo.projects.map(p => p.id === 3 ? { ...p, area_id: 2, stage_id: 5 } : p),
  });
  const user = await home();
  await user.click(screen.getByRole("button", { name: /^Riskli 3/ }));
  expect(screen.queryByText("Veri Bilimi")).toBeNull();
  expect(screen.getAllByRole("button", { name: /, Riskli$/ }).map(el => el.getAttribute("aria-label")?.split(",")[0]))
    .toEqual(["Etkileşim Tasarımı", "Yapay Zekâ", "Kentsel Tasarım"]);
  await user.selectOptions(screen.getByLabelText("Alana göre filtrele"), "2");
  expect(screen.queryByText("Etkileşim Tasarımı")).toBeNull();
  expect(screen.getByText("Yapay Zekâ")).toBeTruthy();
});

test("ticking a focus task sends its id and reloads the snapshot", async () => {
  const user = await home();
  expect(screen.queryByLabelText("Alana göre filtrele")).toBeNull();
  expect(screen.getAllByRole("checkbox")).toHaveLength(5);
  snapshot.mockResolvedValue({ ...demo, focus: demo.focus.slice(1) });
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
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenCalledWith({
    type: "save_deadline", project_id: 1, id: null, label: "Kayıt", date: "2027-01-18",
    time: "09:45:00", zone: null, verified: false,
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
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ type: "save_task", id: 1, due: null }));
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
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ id: 1, time: null, zone: "Etc/UTC" }));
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
  expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ id: 1, time: "16:00:23" }));
  await editDeadline();
  await user.clear(screen.getByLabelText("Saat"));
  await user.type(screen.getByLabelText("Saat"), "16:01");
  await saveDeadline();
  expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ id: 1, time: "16:01:00" }));
});

test("overview names each unverified deadline when the main deadline is verified", async () => {
  snapshot.mockResolvedValue({
    ...demo, projects: demo.projects.map(p => p.id === 3 ? {
      ...p, deadlines: [
        p.deadlines[0]!,
        { ...p.deadlines[1]!, label: "Referans mektupları", verified: false },
        { ...p.deadlines[1]!, id: 99, label: "Portfolyo", verified: false },
      ],
    } : p),
  });
  await home();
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
  }));
});

test("empty database creates the area and opens the first project form", async () => {
  const empty: Snapshot = { today: demo.today, areas: [], projects: [], tasks: [], focus: [] };
  snapshot.mockResolvedValueOnce(empty).mockResolvedValue({ ...empty, areas: demo.areas });
  apply.mockResolvedValueOnce(1);
  const user = userEvent.setup();
  render(<App/>);
  await user.click(await screen.findByRole("button", { name: /Yüksek Lisans alanını oluştur/ }));
  expect(apply).toHaveBeenCalledWith({ type: "create_area", name: "Yüksek Lisans",
    stages: demo.areas[0]!.stages.map(({ name, closed }) => ({ name, closed })),
  });
  const dialog = within(await screen.findByRole("dialog", { name: "Yeni proje" }));
  await user.type(dialog.getByLabelText("Program adı"), "Bilim");
  await user.click(dialog.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({
    type: "save_project", name: "Bilim", area_id: 1, stage_id: 1, id: null,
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

test("deleting a project warns about orphaned tasks and returns to the overview", async () => {
  const user = await detail();
  await user.click(screen.getByRole("button", { name: "Projeyi sil" }));
  const dialog = within(screen.getByRole("alertdialog"));
  expect(dialog.getByText(/Yalnızca bu projeye bağlı görevler de silinecek/)).toBeTruthy();
  expect(apply).not.toHaveBeenCalled();
  snapshot.mockResolvedValue({ ...demo, projects: demo.projects.slice(1) });
  await user.click(dialog.getByRole("button", { name: "Sil" }));
  expect(apply).toHaveBeenCalledWith({ type: "delete_project", id: 1 });
  expect(await screen.findByRole("heading", { name: "Genel durum" })).toBeTruthy();
  expect(screen.queryByText("Veri Bilimi")).toBeNull();
});

test("editing a project sends the selected stage and preserves the other fields", async () => {
  const user = await detail();
  await user.click(screen.getByRole("button", { name: "Projeyi düzenle" }));
  const dialog = within(screen.getByRole("dialog"));
  await user.selectOptions(dialog.getByLabelText("Aşama"), "3");
  await user.clear(dialog.getByLabelText("Beklenen yanıt"));
  await user.click(dialog.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenCalledWith({
    type: "save_project", id: 1, stage_id: 3, area_id: 1, name: "Veri Bilimi",
    institution: "Lindenhöhe Üniversitesi", country: "Almanya", waiting: "", notes: demo.projects[0]!.notes,
  });
});

test("changing stage in the overview keeps the project closed", async () => {
  const user = await home();
  snapshot.mockResolvedValue({ ...demo, projects: demo.projects.map(p => p.id === 1 ? { ...p, stage_id: 3 } : p) });
  await user.click(screen.getByRole("button", { name: "Veri Bilimi aşaması: Hazırlanıyor" }));
  await user.click(screen.getByRole("menuitemradio", { name: "Gönderildi" }));
  expect(apply).toHaveBeenCalledWith({ type: "move_project", id: 1, stage_id: 3, index: 0 });
  expect(await screen.findByRole("button", { name: "Veri Bilimi aşaması: Gönderildi" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Veri Bilimi" })).toBeNull();
});

test("project buttons describe markers and open with Enter", async () => {
  const user = await home();
  const waiting = "Yanıt bekleniyor: Bölümden ek süre onayı";
  const unverified = "Başvuru tarihi doğrulanmadı";
  const row = screen.getByRole("button", { name: /^Veri Bilimi,/, description: waiting });
  expect(within(row).getByTitle(waiting)).toBeTruthy();
  expect(within(screen.getByRole("button", { description: unverified })).getByTitle(unverified)).toBeTruthy();
  row.focus();
  await user.keyboard("{Enter}");
  expect(screen.getByRole("heading", { name: "Veri Bilimi" })).toBeTruthy();
});
