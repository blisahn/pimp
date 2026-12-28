import { toast } from "sonner";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import App from "@/App";
import { loadApi, type Api } from "@/lib/api";
import type { ChatEvent, Conversation } from "@/lib/chat";
import { demo, demoHistory } from "@/lib/demo";
import { demoChat } from "@/lib/demo-chat";
import { AnswerText } from "./Answer";
import { failures, notices, sendFailures } from "./words";

vi.mock("@/lib/api", () => ({ loadApi: vi.fn() }));
let api: Api;
let saved: Conversation;
beforeEach(async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addListener() {}, addEventListener() {}, removeEventListener() {} }));
  api = {
    ...demoChat(), snapshot: async () => demo, dataVersion: async () => demo.data_version,
    backupStatus: async () => ({ backups: [{ day: "2027-01-01", size: 10 }], last_failure: false }),
  };
  saved = await api.chatOpen((await api.chatList())[0]!.id!);
  vi.mocked(loadApi).mockResolvedValue(api);
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
async function start() {
  render(<App/>);
  await screen.findByRole("button", { name: "Sohbet" });
  fireEvent.keyDown(window, { key: "j", ctrlKey: true });
  await screen.findByText("Nereden başlayalım?");
  return screen.getByPlaceholderText("Sor ya da yaptır");
}
async function earlier() {
  await start();
  click("Önceki sohbetler");
  fireEvent.click(await screen.findByText(saved.title));
  await within(screen.getByRole("log")).findAllByText("Geri al");
}

test("shortcut, composition, streaming corrections, closed drafts, stop, retry and switching", async () => {
  let emit!: (event: ChatEvent) => void;
  let resolve!: (result: Conversation) => void;
  api.chatSend = vi.fn((_, event) => {
    emit = event;
    event({ type: "started", data: saved.id });
    return new Promise<Conversation>(done => { resolve = done; });
  });
  api.chatCancel = vi.fn(async () => {
    saved.messages[0]!.text = "Question";
    Object.assign(saved.messages[1]!, { error: "cancelled", text: "Partial" });
    resolve(saved);
  });
  const input = await start();
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "Question" } });
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
  expect(api.chatSend).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter" });
  act(() => emit({ type: "text", data: "Initial" }));
  expect(screen.getByText("Initial")).toBeTruthy();
  act(() => emit({ type: "text_replaced", data: "Partial" }));
  expect(screen.queryByText("Initial")).toBeNull();
  expect(screen.getByText("Partial")).toBeTruthy();
  fireEvent.change(input, { target: { value: "Draft" } });
  fireEvent.keyDown(input, { key: "Escape" });
  expect(document.activeElement).toBe(button("Sohbet"));
  expect(api.chatCancel).not.toHaveBeenCalled();
  click("Sohbet");
  expect(screen.getByDisplayValue("Draft")).toBeTruthy();
  click("Durdur");
  await screen.findByText(failures.cancelled[0]);
  fireEvent.change(screen.getByLabelText("Asistan"), { target: { value: "claude" } });
  click("Tekrar dene");
  expect(api.chatSend).toHaveBeenLastCalledWith(expect.objectContaining({ backend: "claude", text: "Question" }), expect.anything());
});

test("no automatic paid selection and no retained password", async () => {
  api.chatStatus = async b => b === "codex" || b === "claude" ? { type: "not_installed" } : { type: "api_ready" };
  const set = vi.spyOn(api, "chatSetKey");
  await start();
  expect((screen.getByLabelText("Asistan") as HTMLSelectElement).value).toBe("");
  fireEvent.click(document.querySelector(".settings-trigger")!);
  const editor = (await screen.findByText("OpenAI API", { selector: "strong" })).parentElement!.parentElement!;
  const scope = within(editor);
  fireEvent.click(await scope.findByText("Değiştir"));
  const input = scope.getByLabelText("OpenAI API anahtarı") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "fictional-secret" } });
  fireEvent.click(scope.getByText("Kaydet"));
  expect(input.value).toBe("");
  expect(set).toHaveBeenCalledExactlyOnceWith("open_ai_api", "fictional-secret");
  await scope.findByText("Anahtar kayıtlı");
  expect(document.body.innerHTML + JSON.stringify(localStorage)).not.toContain("fictional-secret");
});

test("undo all stops on concurrent edit, newest first", async () => {
  saved.messages[1]!.change_ids = [3, 4];
  api.chatOpen = async () => saved;
  const apply = vi.spyOn(api, "apply");
  apply.mockResolvedValueOnce(null).mockRejectedValueOnce({ code: "changed_since" });
  await earlier();
  click("Tümünü geri al");
  await screen.findByText(/Geri alma durdu/);
  expect(apply.mock.calls.map(([action]) => action)).toEqual([{ type: "undo_change", id: 4 }, { type: "undo_change", id: 3 }]);
});

test("single undo and restored conversation lose obsolete cards", async () => {
  Object.assign(api, demoChat({ allowRestore: true }));
  vi.spyOn(api, "chatOpen");
  await earlier();
  click("Geri al");
  await screen.findByText("Geri alındı");
  fireEvent.click(document.querySelector(".settings-trigger")!);
  fireEvent.click(await screen.findByText("Geri yükle"));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByText("Geri yükle"));
  await waitFor(() => expect(api.chatOpen).toHaveBeenCalledTimes(2));
  expect(screen.queryByText("Geri alındı")).toBeNull();
});

test("reload follows a running turn until idle, then lists damaged records and deletes", async () => {
  Object.assign(api, demoChat({ damaged: true, remaining: ["codex"] }));
  let running = true;
  api.chatStatusTurn = async () => running ? { type: "running", id: saved.id } : { type: "idle" };
  api.chatCancel = async () => { running = false; };
  vi.spyOn(api, "chatDelete");
  localStorage.setItem("pimp.settings", '{"chatOpen":true,"docked":true}');
  render(<App/>);
  fireEvent.click(await screen.findByRole("button", { name: "Durdur" }));
  await within(screen.getByRole("log")).findAllByText("Geri al", {}, { timeout: 2500 });
  click("Önceki sohbetler");
  await screen.findByText("Hasarlı sohbet");
  click("Sil " + saved.title);
  await screen.findByText("Bu işlem geri alınamaz.");
  click("Sil");
  await screen.findByText(/Kopya silinemedi.*Codex/);
  expect(api.chatDelete).toHaveBeenCalledWith(saved.id);
  click("Önceki sohbetler");
  expect(screen.getByText("Nereden başlayalım?")).toBeTruthy();
});

test("Markdown limits elements and destinations, all codes have two translations", () => {
  const { container } = render(<AnswerText text={'<script>alert(1)</script>\n\n![x](https://example.org/x) [evil](javascript:alert) [ok](https://example.org) ~~old~~'}/>);
  expect(container.querySelector("img,script")).toBeNull();
  expect(container.querySelectorAll("a")).toHaveLength(1);
  expect(container.querySelector("a")?.title).toBe("https://example.org/");
  expect(container.querySelector("del")?.textContent).toBe("old");
  for (const pair of Object.values({ ...failures, ...notices, ...sendFailures })) {
    const [tr, en] = pair!;
    expect(tr && en).toBeTruthy();
    expect(tr).not.toBe(en);
  }
});

test("a closed turn finishes unseen, reopening clears the indicator and keeps the draft", async () => {
  let resolve!: (data: Conversation) => void;
  api.chatSend = () => new Promise(done => { resolve = done; });
  const input = await start();
  click("Bu hafta önceliklerim neler?");
  fireEvent.change(input, { target: { value: "Next" } });
  click("Sabitle");
  click("Sohbet");
  expect(screen.getByLabelText("Yanıtlıyor")).toBeTruthy();
  await act(async () => resolve(saved));
  expect(screen.getByLabelText("Yeni yanıt")).toBeTruthy();
  click("Sohbet");
  expect(screen.queryByLabelText("Yeni yanıt")).toBeNull();
  expect(screen.getByDisplayValue("Next")).toBeTruthy();
  expect(JSON.parse(localStorage.getItem("pimp.settings")!)).toMatchObject({ chatOpen: true, docked: true });
});

test("undo all completes for two independent changes", async () => {
  saved.messages[1]!.change_ids = [3, 4];
  api.chatOpen = async () => saved;
  await earlier();
  click("Tümünü geri al");
  await waitFor(() => expect(screen.getAllByText("Geri alındı")).toHaveLength(2));
});

test("refresh announces concurrent external writes but skips the visible chat's IDs", async () => {
  let changes = false;
  const info = vi.spyOn(toast, "info");
  api.history = vi.fn(async () => changes ? demoHistory.slice(0, 2) : []);
  api.chatSend = async () => {
    changes = true;
    return saved;
  };
  await start();
  click("Bu hafta önceliklerim neler?");
  await within(screen.getByRole("log")).findByText("Geri al");
  fireEvent.focus(window);
  await waitFor(() => expect(info).toHaveBeenCalledWith("Codex 1 değişiklik yaptı", expect.anything()));
  expect(info).toHaveBeenCalledTimes(1);
});

test("switching conversations hides old changes during loading and ignores unrelated rows", async () => {
  const second = structuredClone(saved);
  second.id = "second-chat";
  second.title = "Second conversation";
  second.messages[1]!.text = "Second answer";
  second.messages[1]!.change_ids = [99];
  const list = await api.chatList();
  api.chatList = async () => [...list, { ...second, type: "summary" }];
  let finishOpen!: (value: Conversation) => void;
  api.chatOpen = async id => id === saved.id ? saved : new Promise(done => { finishOpen = done; });
  let finishChanges!: (value: typeof demoHistory) => void;
  const change = demoHistory[1]!;
  api.changes = ids => ids.includes(99) ? new Promise(done => { finishChanges = done; }) : Promise.resolve([change]);
  const apply = vi.spyOn(api, "apply");
  await earlier();
  click("Önceki sohbetler");
  fireEvent.click(await screen.findByText(second.title));
  const log = within(screen.getByRole("log"));
  expect(log.queryByText("Geri al")).toBeNull();
  await act(async () => finishOpen(second));
  expect(log.getByText("Second answer")).toBeTruthy();
  expect(log.queryByText("Geri al")).toBeNull();
  await act(async () => finishChanges([change, { ...change, id: 99 }]));
  const undo = log.getAllByRole("button", { name: "Geri al" });
  expect(undo).toHaveLength(1);
  fireEvent.click(undo[0]!);
  expect(apply).toHaveBeenCalledExactlyOnceWith({ type: "undo_change", id: 99 });
});

test("uses the saved model during catalog loading and selects the default if it is absent", async () => {
  const catalog = await api.chatModels();
  const fallback = catalog.find(group => group.backend === "open_ai_api")!.default;
  let loadCatalog!: (data: typeof catalog) => void;
  api.chatModels = () => new Promise(done => { loadCatalog = done; });
  api.chatStatus = async () => ({ type: "api_ready" });
  api.chatSend = vi.fn(async () => ({ ...saved, messages: [] }));
  localStorage.setItem("pimp.settings", JSON.stringify({ backend: "open_ai_api", open_ai_api: "saved-model" }));
  const input = await start();
  fireEvent.change(input, { target: { value: "First question" } });
  click("Gönder");
  expect(api.chatSend).toHaveBeenNthCalledWith(1, expect.objectContaining({ model: "saved-model" }), expect.anything());
  await act(async () => loadCatalog(catalog));
  fireEvent.click(document.querySelector(".settings-trigger")!);
  const editor = (await screen.findByText("OpenAI API", { selector: "strong" })).parentElement!.parentElement!;
  expect((within(editor).getByLabelText("Model") as HTMLSelectElement).value).toBe(fallback);
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  fireEvent.change(input, { target: { value: "Next question" } });
  click("Gönder");
  expect(api.chatSend).toHaveBeenNthCalledWith(2, expect.objectContaining({ model: fallback }), expect.anything());
});

test.each(["save", "remove"])("blocks sending and automatic Settings while a key is pending (%s)", async operation => {
  localStorage.setItem("pimp.settings", JSON.stringify({ backend: "open_ai_api" }));
  api.chatStatus = async () => ({ type: "api_ready" });
  api.chatSend = vi.fn(async () => saved);
  let finish!: () => void;
  const pending = () => new Promise<void>(done => { finish = done; });
  api.chatSetKey = pending;
  api.chatClearKey = pending;
  const input = await start();
  fireEvent.click(document.querySelector(".settings-trigger")!);
  const dialog = await screen.findByRole("dialog");
  const editor = within(within(dialog).getByText("OpenAI API", { selector: "strong" }).parentElement!.parentElement!);
  if (operation === "save") {
    fireEvent.click(await editor.findByText("Değiştir"));
    fireEvent.change(editor.getByLabelText("OpenAI API anahtarı"), { target: { value: "fictional-key" } });
    fireEvent.click(editor.getByText("Kaydet"));
  } else {
    fireEvent.click(await editor.findByText("Kaldır"));
  }
  fireEvent.keyDown(dialog, { key: "Escape" });
  fireEvent.change(input, { target: { value: "Preserved draft" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect((button("Gönder") as HTMLButtonElement).disabled).toBe(true);
  expect(api.chatSend).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByDisplayValue("Preserved draft")).toBeTruthy();
  await act(async () => finish());
  click("Gönder");
  expect(api.chatSend).toHaveBeenCalledOnce();
});

test.each([
  ["chat_busy", "Başka bir yanıt bekleniyor."],
  ["chat_not_found", "Sohbet bulunamadı."],
  ["chat_damaged", "Sohbet hasarlı."],
  ["chat_storage", "Sohbet kaydedilemedi. Disk alanını kontrol et."],
])("returns an unsaved message to the draft on %s", async (code, reason) => {
  let reject!: (error: unknown) => void;
  api.chatSend = () => new Promise((_, failed) => { reject = failed; });
  const input = await start();
  fireEvent.change(input, { target: { value: "Original question" } });
  click("Gönder");
  expect(within(screen.getByRole("log")).getByText("Original question")).toBeTruthy();
  fireEvent.change(input, { target: { value: "New draft" } });
  await act(async () => reject({ code }));
  expect((await screen.findByText(reason)).getAttribute("role")).toBe("alert");
  expect((input as HTMLTextAreaElement).value).toBe("Original question\nNew draft");
  expect(within(screen.getByRole("log")).queryByText("Original question")).toBeNull();
});

test("keeps the saved question and partial reply when sending rejects after started", async () => {
  api.chatSend = async (_, event) => {
    event({ type: "started", data: saved.id });
    event({ type: "text", data: "Partial answer" });
    throw { code: "chat_worker" };
  };
  const input = await start();
  fireEvent.change(input, { target: { value: "Saved question" } });
  click("Gönder");
  await screen.findByText(failures.interrupted[0]);
  const log = within(screen.getByRole("log"));
  expect(log.getByText("Saved question")).toBeTruthy();
  expect(log.getByText("Partial answer")).toBeTruthy();
  expect((input as HTMLTextAreaElement).value).toBe("");
});
