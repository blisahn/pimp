import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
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

test("deadline forms preserve seconds and serialize absent fields as null", async () => {
  const user = await detail();
  expect(screen.getByText(/16:00:00 · Europe\/Berlin/)).toBeTruthy();
  expect(screen.getByText(/Yerel saatle 2 Oca 2027 · 18:00:00/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Son tarih ekle" }));
  await user.type(screen.getByLabelText("Başlık"), "Kayıt");
  fireEvent.change(screen.getByLabelText("Tarih"), { target: { value: "2027-01-18" } });
  fireEvent.change(screen.getByLabelText("Saat"), { target: { value: "09:45" } });
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenCalledWith({
    type: "save_deadline", project_id: 1, id: null, label: "Kayıt", date: "2027-01-18",
    time: "09:45:00", zone: null, verified: false,
  });
  await user.click(screen.getByRole("button", { name: "Başvuru kaydını düzenle" }));
  fireEvent.change(screen.getByLabelText("Saat"), { target: { value: "" } });
  await user.click(screen.getByRole("button", { name: "Kaydet" }));
  expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ id: 1, time: null, zone: "Europe/Berlin" }));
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
