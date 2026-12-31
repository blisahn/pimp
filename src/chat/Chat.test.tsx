import userEvent from "@testing-library/user-event";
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
let projects: typeof demo.projects;
beforeEach(async () => {
  vi.spyOn(navigator, "language", "get").mockReturnValue("tr-TR");
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.hasPointerCapture = () => false;
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addListener() {}, addEventListener() {}, removeEventListener() {} }));
  projects = demo.projects;
  api = {
    ...demoChat({ projects: () => projects }), snapshot: async () => demo, dataVersion: async () => demo.data_version,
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
  act(() => emit({ type: "text_replaced", data: ["Partial", [], []] }));
  expect(screen.queryByText("Initial")).toBeNull();
  expect(screen.getByText("Partial")).toBeTruthy();
  fireEvent.change(input, { target: { value: "Draft" } });
  fireEvent.keyDown(input, { key: "Escape" });
  expect(document.activeElement).toBe(button("Sohbeti aç"));
  expect(api.chatCancel).not.toHaveBeenCalled();
  click("Sohbeti aç");
  expect(screen.getByDisplayValue("Draft")).toBeTruthy();
  click("Durdur");
  await screen.findByText(failures.cancelled[0]);
  await userEvent.click(screen.getByLabelText("Asistan"));
  await userEvent.click(screen.getByRole("option", { name: "Claude Code" }));
  click("Tekrar dene");
  expect(api.chatSend).toHaveBeenLastCalledWith(expect.objectContaining({ backend: "claude", text: "Question" }), expect.anything());
});

test.each([
  ["codex", "Sohbet"],
  ["open_ai_api", "API anahtarları"],
])("chat setup opens the right section for %s", async (backend, name) => {
  localStorage.setItem("pimp.settings", JSON.stringify({ backend }));
  api.chatStatus = async b => b === "codex" || b === "claude" ? { type: "not_installed" } : { type: "no_key" };
  await start();
  fireEvent.click(await within(document.querySelector<HTMLElement>(".chat-thread")!).findByRole("button", { name: "Ayarlar" }));
  expect(screen.getByRole("tab", { name, selected: true })).toBeTruthy();
});

test("a running reply blocks key editing and backup restore", async () => {
  api.chatStatusTurn = async () => ({ type: "running", id: saved.id });
  api.chatStatus = async () => ({ type: "no_key" });
  localStorage.setItem("pimp.settings", JSON.stringify({ chatOpen: true }));
  render(<App/>);
  await screen.findByRole("button", { name: "Durdur" });
  fireEvent.click(document.querySelector(".settings-trigger")!);
  await userEvent.click(screen.getByRole("tab", { name: "API anahtarları" }));
  expect((await screen.findByLabelText("OpenAI API anahtarı")).matches(":disabled")).toBe(true);
  await userEvent.click(screen.getByRole("tab", { name: "Yedekler" }));
  expect(await screen.findByRole("button", { name: "Geri yükle" })).toHaveProperty("disabled", true);
});

test("closing settings discards an unfinished API key", async () => {
  api.chatStatus = async () => ({ type: "no_key" });
  const save = vi.spyOn(api, "chatSetKey");
  await start();
  async function openKeys() {
    fireEvent.click(document.querySelector(".settings-trigger")!);
    expect(screen.getByRole("tab", { name: "Görünüm", selected: true })).toBeTruthy();
    await userEvent.click(screen.getByRole("tab", { name: "API anahtarları" }));
    return screen.findByLabelText("OpenAI API anahtarı");
  }
  fireEvent.change(await openKeys(), { target: { value: "unfinished-key" } });
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(await openKeys()).toHaveProperty("value", "");
  expect(save).not.toHaveBeenCalled();
  expect(JSON.stringify(localStorage)).not.toContain("unfinished-key");
});

test("the assistant list opens Settings by keyboard without choosing it", async () => {
  await start();
  const list = screen.getByLabelText("Asistan");
  const chosen = list.textContent;
  list.focus();
  await userEvent.keyboard("{Enter}{End}{Enter}");
  const dialog = await screen.findByRole("dialog", { name: "Ayarlar" });
  await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  expect(list.textContent).toBe(chosen);
});

test("no automatic paid selection and no retained password", async () => {
  api.chatStatus = async b => b === "codex" || b === "claude" ? { type: "not_installed" } : { type: "api_ready" };
  const set = vi.spyOn(api, "chatSetKey");
  await start();
  expect(screen.getByLabelText("Asistan").textContent).toBe("Asistan seç");
  fireEvent.click(document.querySelector(".settings-trigger")!);
  await userEvent.click(screen.getByRole("tab", { name: "API anahtarları" }));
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
  await userEvent.click(screen.getByRole("tab", { name: "Yedekler" }));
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
  click("Sohbet menüsü · " + saved.title);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Sil" }));
  await screen.findByText(/Bu işlem geri alınamaz/);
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
  click("Sohbeti daralt");
  expect(screen.getByLabelText("Yanıtlıyor")).toBeTruthy();
  await act(async () => resolve(saved));
  expect(screen.getByLabelText("Yeni yanıt")).toBeTruthy();
  click("Sohbeti aç");
  expect(screen.queryByLabelText("Yeni yanıt")).toBeNull();
  expect(screen.getByDisplayValue("Next")).toBeTruthy();
  expect(JSON.parse(localStorage.getItem("pimp.settings")!)).toMatchObject({ chatOpen: true });
  expect(localStorage.getItem("pimp.settings")).not.toContain("docked");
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
  api.chatList = async () => [...list, { ...second, project: null, unanswered: false, type: "summary" }];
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
  await userEvent.click(screen.getByRole("tab", { name: "API anahtarları" }));
  const editor = (await screen.findByText("OpenAI API", { selector: "strong" })).parentElement!.parentElement!;
  expect(within(editor).getByRole("combobox", { name: "Model" }).textContent).toBe(fallback);
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  fireEvent.change(input, { target: { value: "Next question" } });
  click("Gönder");
  expect(api.chatSend).toHaveBeenNthCalledWith(2, expect.objectContaining({ model: fallback }), expect.anything());
});

async function chooseModel(name: string) {
  await userEvent.click(screen.getByLabelText("Model"));
  await userEvent.click(await screen.findByRole("option", { name }));
}
const stored = () => JSON.parse(localStorage.getItem("pimp.settings")!);

test("the model is chosen per assistant, sent with the message and locked during a reply", async () => {
  localStorage.setItem("pimp.settings", JSON.stringify({ backend: "claude" }));
  let resolve!: (result: Conversation) => void;
  api.chatSend = vi.fn(() => new Promise<Conversation>(done => { resolve = done; }));
  const input = await start();
  expect(screen.getByLabelText("Model").textContent).toBe("Varsayılan");
  await userEvent.click(screen.getByLabelText("Model"));
  await waitFor(() => expect(screen.getAllByRole("option").map(o => o.textContent))
    .toEqual(["Varsayılan", "Fable", "Opus", "Sonnet", "Haiku"]));
  await userEvent.click(screen.getByRole("option", { name: "Sonnet" }));
  await userEvent.click(screen.getByLabelText("Asistan"));
  await userEvent.click(screen.getByRole("option", { name: "Codex" }));
  expect(screen.getByLabelText("Model").textContent).toBe("Varsayılan");
  await userEvent.click(screen.getByLabelText("Asistan"));
  await userEvent.click(screen.getByRole("option", { name: "Claude Code" }));
  expect(screen.getByLabelText("Model").textContent).toBe("Sonnet");
  fireEvent.change(input, { target: { value: "Question" } });
  click("Gönder");
  expect(api.chatSend).toHaveBeenLastCalledWith(expect.objectContaining({ backend: "claude", model: "sonnet" }), expect.anything());
  expect(screen.getByLabelText("Model")).toHaveProperty("disabled", true);
  await act(async () => resolve(saved));
  expect(screen.getByLabelText("Model")).toHaveProperty("disabled", false);
  await chooseModel("Varsayılan");
  expect(stored().claude).toBeUndefined();
  fireEvent.change(input, { target: { value: "Next" } });
  click("Gönder");
  expect(api.chatSend).toHaveBeenLastCalledWith(expect.objectContaining({ model: null }), expect.anything());
});

test("the model list of an API is the choice in Settings", async () => {
  api.chatStatus = async () => ({ type: "api_ready" });
  localStorage.setItem("pimp.settings", JSON.stringify({ backend: "anthropic_api" }));
  await start();
  const group = (await api.chatModels()).find(g => g.backend === "anthropic_api")!;
  const other = group.choices.find(c => c.id !== group.default)!.id;
  await chooseModel(other);
  expect(stored().anthropic_api).toBe(other);
  expect(screen.getByLabelText("Asistan").textContent).toBe("Anthropic API · ücretli");
  fireEvent.click(document.querySelector(".settings-trigger")!);
  await userEvent.click(screen.getByRole("tab", { name: "API anahtarları" }));
  const editor = (await screen.findByText("Anthropic API", { selector: "strong" })).parentElement!.parentElement!;
  expect(within(editor).getByRole("combobox", { name: "Model" }).textContent).toBe(other);
});

test("a model that is gone falls back to the default and says so", async () => {
  localStorage.setItem("pimp.settings", JSON.stringify({ backend: "codex", codex: "retired-model" }));
  api.chatSend = vi.fn(async () => saved);
  const input = await start();
  await screen.findByText("Kayıtlı model artık yok, varsayılan kullanılıyor.");
  expect(screen.getByLabelText("Model").textContent).toBe("Varsayılan");
  fireEvent.change(input, { target: { value: "Question" } });
  click("Gönder");
  expect(api.chatSend).toHaveBeenLastCalledWith(expect.objectContaining({ model: null }), expect.anything());
  await waitFor(() => expect(screen.getByLabelText("Model")).toHaveProperty("disabled", false));
  await chooseModel("Varsayılan");
  expect(screen.queryByText("Kayıtlı model artık yok, varsayılan kullanılıyor.")).toBeNull();
});

test("a refused model keeps the draft and reads the list again", async () => {
  localStorage.setItem("pimp.settings", JSON.stringify({ backend: "codex", codex: "fictional-model" }));
  const list = vi.fn(async () => [{ id: "fictional-model", name: "Fictional" }]);
  api.chatModelChoices = list;
  api.chatSend = async (request, event) => {
    if (!request.model) return saved;
    event({ type: "started", data: saved.id });
    const reply = { ...saved.messages[1]!, text: "", steps: [], change_ids: [], model: null, error: "model_unavailable" as const };
    return { ...saved, messages: [{ ...saved.messages[0]!, text: request.text }, reply] };
  };
  const input = await start();
  await waitFor(() => expect(screen.getByLabelText("Model").textContent).toBe("Fictional"));
  fireEvent.change(input, { target: { value: "Question" } });
  click("Gönder");
  await screen.findByText(failures.model_unavailable[0]);
  expect((input as HTMLTextAreaElement).value).toBe("Question");
  expect(list).toHaveBeenCalledTimes(2);
  await chooseModel("Varsayılan");
  click("Tekrar dene");
  await waitFor(() => expect((input as HTMLTextAreaElement).value).toBe(""));
});

test("only the latest model list can update choices after a refusal", async () => {
  localStorage.setItem("pimp.settings", JSON.stringify({ backend: "codex", codex: "retired" }));
  const lists: ((list: { id: string; name: string }[]) => void)[] = [];
  api.chatModelChoices = vi.fn<Api["chatModelChoices"]>(() => new Promise(resolve => lists.push(resolve)));
  api.chatSend = vi.fn(async () => {
    saved.messages[1]!.error = "model_unavailable";
    return saved;
  });
  const input = await start();
  await waitFor(() => expect(lists).toHaveLength(1));
  fireEvent.change(input, { target: { value: "Question" } });
  click("Gönder");
  await waitFor(() => expect(lists).toHaveLength(2));
  await act(async () => lists[1]!([{ id: "available", name: "Available" }]));
  await act(async () => lists[0]!([{ id: "retired", name: "Retired" }]));
  expect(screen.getByLabelText("Model").textContent).toBe("Varsayılan");
  expect(screen.getByText(/Kayıtlı model artık yok/)).toBeTruthy();
});

test("a question answer refused by the model returns to the existing draft", async () => {
  saved.messages[1]!.questions = [{ title: "When?", options: ["May", "June"], multiple: true }];
  vi.spyOn(api, "chatOpen").mockResolvedValueOnce(saved);
  api.chatSend = vi.fn<Api["chatSend"]>(async (request, emit) => {
    emit({ type: "started", data: saved.id });
    return { ...saved, messages: [...saved.messages,
      { ...saved.messages[0]!, text: request.text },
      { ...saved.messages[1]!, questions: [], error: "model_unavailable" },
    ] };
  });
  await earlier();
  const input = screen.getByPlaceholderText("Sor ya da yaptır");
  fireEvent.change(input, { target: { value: "Next topic" } });
  fireEvent.change(screen.getByPlaceholderText("Başka bir şey yaz"), { target: { value: "July" } });
  fireEvent.click(within(screen.getByRole("log")).getByRole("button", { name: "Gönder" }));
  await screen.findByText(failures.model_unavailable[0]);
  expect(input).toHaveProperty("value", "> When?\nJuly\nNext topic");
});

test("retry removes only the restored text even after switching chats", async () => {
  let finish!: (result: Conversation) => void;
  api.chatSend = vi.fn<Api["chatSend"]>((request, emit) => {
    emit({ type: "started", data: request.id ?? saved.id });
    return new Promise(resolve => { finish = resolve; });
  });
  const refused = { ...saved, messages: [
    { ...saved.messages[0]!, text: "First" },
    { ...saved.messages[1]!, error: "model_unavailable" as const },
  ] };
  const open = api.chatOpen;
  api.chatOpen = id => id === saved.id ? Promise.resolve(refused) : open(id);
  const input = await start();
  fireEvent.change(input, { target: { value: "First" } });
  click("Gönder");
  fireEvent.change(input, { target: { value: "Next topic" } });
  click("Sohbet");
  fireEvent.click(await screen.findByText("Ders içerikleri"));
  await screen.findByText("Hangi dersleri eklemeliyim?");
  await act(async () => finish(refused));
  fireEvent.click(screen.getByText(saved.title));
  await waitFor(() => expect(input).toHaveProperty("value", "First\nNext topic"));
  click("Tekrar dene");
  expect(input).toHaveProperty("value", "Next topic");
  await act(async () => finish(refused));
  expect(input).toHaveProperty("value", "First\nNext topic");
  fireEvent.change(input, { target: { value: "Edited first\nNext topic" } });
  click("Tekrar dene");
  await act(async () => finish(refused));
  expect(input).toHaveProperty("value", "Edited first\nNext topic");
  expect(api.chatSend).toHaveBeenCalledTimes(3);
});

test("reopening chat checks only failed or expired statuses while Settings checks all", async () => {
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const status = vi.fn<Api["chatStatus"]>(async b => b === "codex" ? { type: "ready", data: "test" }
    : b === "open_ai_api" ? { type: "api_ready" } : { type: "not_installed" });
  api.chatStatus = status;
  await start();
  await waitFor(() => expect(screen.getByLabelText("Asistan").textContent).toBe("Codex"));
  expect(status).toHaveBeenCalledTimes(4);
  click("Sohbeti daralt");
  now += 299_999;
  click("Sohbeti aç");
  expect(status.mock.calls.slice(4).map(([b]) => b)).toEqual(["claude", "anthropic_api"]);
  click("Sohbeti daralt");
  now++;
  click("Sohbeti aç");
  expect(status).toHaveBeenCalledTimes(10);
  fireEvent.click(document.querySelector(".settings-trigger")!);
  expect(status).toHaveBeenCalledTimes(14);
});

test.each(["not_signed_in", "missing", "too_old", "key_rejected"] as const)(
  "a turn failure (%s) makes only its assistant status stale",
  async failure => {
    const status = vi.spyOn(api, "chatStatus").mockImplementation(async b =>
      b.endsWith("_api") ? { type: "api_ready" } : { type: "ready", data: "test" });
    localStorage.setItem("pimp.settings", JSON.stringify({ backend: failure === "key_rejected" ? "open_ai_api" : "codex" }));
    api.chatSend = async () => {
      Object.assign(saved.messages[1]!, { backend: stored().backend, error: failure });
      return saved;
    };
    const input = await start();
    await act(async () => {});
    fireEvent.change(input, { target: { value: "Question" } });
    click("Gönder");
    await screen.findByText(failures[failure][0]);
    click("Sohbeti daralt");
    click("Sohbeti aç");
    expect(status.mock.calls.slice(4)).toEqual([[stored().backend]]);
  },
);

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
  await userEvent.click(screen.getByRole("tab", { name: "API anahtarları" }));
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

test("streams notes, steps and Markdown in order with a single live status", async () => {
  let emit!: (event: ChatEvent) => void;
  let finish!: (conversation: Conversation) => void;
  api.chatSend = (_, event) => {
    emit = event;
    return new Promise(resolve => { finish = resolve; });
  };
  await start();
  vi.useFakeTimers();
  try {
    click("Bu hafta önceliklerim neler?");
    const log = screen.getByRole("log");
    expect(log.querySelector(".chat-active")?.textContent).toBe("Düşünüyor…");
    act(() => vi.advanceTimersByTime(3000));
    expect(screen.getByText("Düşünüyor… 3 sn")).toBeTruthy();
    const note = "**İş🙂**";
    const step = { at: note.length, tool: "get_project", state: "running" } as const;
    act(() => {
      emit({ type: "note", data: [0, { from: 0, to: null }] });
      emit({ type: "text", data: note });
    });
    expect(log.querySelector(".chat-note strong")?.textContent).toBe("İş🙂");
    expect(screen.getByText("Yazıyor…")).toBeTruthy();
    act(() => {
      emit({ type: "note", data: [0, { from: 0, to: step.at }] });
      emit({ type: "step_started", data: [0, step] });
    });
    expect(log.querySelectorAll(".chat-active")).toHaveLength(1);
    expect(log.querySelector(".chat-active")?.textContent).toBe("Projeyi okuyor");
    act(() => emit({ type: "step_finished", data: [0, { ...step, state: "finished" }] }));
    expect(screen.getByText("Düşünüyor…")).toBeTruthy();
    const answer = "## Plan\n\n- **Bir**\n\n| A | B |\n|---|---|\n| 1 | 2 |";
    act(() => emit({ type: "text", data: answer }));
    expect([...log.querySelectorAll(".chat-note strong,.chat-step,h2,li strong,td")].map(el => el.textContent))
      .toEqual(["İş🙂", "Projeyi okudu", "Plan", "Bir", "1", "2"]);
    const row = log.querySelector(".chat-reply");
    act(() => vi.advanceTimersByTime(900));
    expect(screen.getByText("Düşünüyor…")).toBeTruthy();
    Object.assign(saved.messages[1]!, { text: note + answer, notes: [{ from: 0, to: note.length }],
      steps: [{ ...step, state: "finished" }], change_ids: [] });
    await act(async () => finish(saved));
    expect(log.querySelector(".chat-reply")).toBe(row);
    expect(log.querySelector(".chat-active")).toBeNull();
  } finally { vi.useRealTimers(); }
});

test("shows the last note as the answer when reopening a note-only turn", async () => {
  Object.assign(saved.messages[1]!, { text: "OneTwo", notes: [{ from: 0, to: 3 }, { from: 3, to: 6 }] });
  api.chatOpen = async () => saved;
  await earlier();
  expect(screen.getByText("One").closest(".chat-note")).toBeTruthy();
  expect(screen.getByText("Two").closest(".chat-note")).toBeNull();
  expect(screen.getByRole("log").querySelector("[data-fresh=true],.chat-check")).toBeNull();
});

test("keeps completed blocks while previewing incomplete Markdown", () => {
  const { container, rerender } = render(<AnswerText streaming text="**First**"/>);
  const first = container.querySelector("strong");
  const show = (tail: string) => rerender(<AnswerText streaming text={"**First**\n\n" + tail}/>);
  show("| A | B |\n|---|");
  expect(container.querySelectorAll("th")).toHaveLength(2);
  show("**Next");
  expect(container.querySelectorAll("strong")[1]?.textContent).toBe("Next");
  show("[Guide](https://example");
  expect(container.querySelector("a")).toBeNull();
  show("```js\nfoo\n\nbar");
  expect(container.querySelector("pre")?.textContent).toContain("foo\n\nbar");
  expect(container.querySelector("strong")).toBe(first);
});

async function openQuestions(single = false) {
  const answer = saved.messages[1]!;
  answer.steps = [{ tool: "mcp__pimp__ask_user", at: 0, state: "finished" }];
  answer.questions = [{ title: "Tarih", options: ["Mart", "Nisan"], multiple: false }];
  if (!single) answer.questions.push({
    title: "[Belgeler](https://example.org)", options: ["**CV**", "Referans"], multiple: true,
  });
  api.chatOpen = async () => saved;
  api.chatSend = vi.fn(async request => ({
    ...saved, messages: [...saved.messages, { ...saved.messages[0]!, text: request.text },
      { ...answer, steps: [], questions: [], text: "Devam", change_ids: [] }],
  }));
  await earlier();
  return within(screen.getByRole("log"));
}

test("reopened questions accept keyboard choices and own text, and keep them on send failure", async () => {
  const user = userEvent.setup();
  const log = await openQuestions();
  expect(log.getByText("[Belgeler](https://example.org)").querySelector("a")).toBeNull();
  expect(log.queryByText("Bir adım tamamladı")).toBeNull();
  const send = () => log.getByRole("button", { name: "Gönder" }) as HTMLButtonElement;
  expect(send().disabled).toBe(true);
  const march = log.getByRole("radio", { name: "Mart" }) as HTMLInputElement;
  march.focus();
  await user.keyboard(" ");
  expect(march.checked).toBe(true);
  expect(send().disabled).toBe(true);
  const [date, documents] = log.getAllByPlaceholderText("Başka bir şey yaz");
  await user.type(date!, "Mayıs");
  expect(march.checked).toBe(false);
  const cv = log.getByRole("checkbox", { name: "**CV**" });
  cv.focus();
  await user.keyboard(" ");
  await user.click(log.getByRole("checkbox", { name: "Referans" }));
  await user.type(documents!, "Notlar");
  expect(send().disabled).toBe(false);
  vi.mocked(api.chatSend).mockRejectedValueOnce({ code: "chat_busy" });
  await user.click(send());
  await screen.findByRole("alert");
  expect(log.getByDisplayValue("Mayıs")).toBeTruthy();
  expect(log.getByRole("checkbox", { name: "**CV**", checked: true })).toBeTruthy();
  expect((screen.getByPlaceholderText("Sor ya da yaptır") as HTMLTextAreaElement).value).toBe("");
  await user.click(send());
  await log.findByText("Devam", { selector: "p" });
  expect(api.chatSend).toHaveBeenLastCalledWith(expect.objectContaining({
    text: "> Tarih\nMayıs\n\n> [Belgeler](https://example.org)\n**CV**, Referans, Notlar",
  }), expect.anything());
  expect(document.querySelector(".chat-question-quote")?.textContent).toContain("> Tarih");
  expect(log.queryByRole("radio")).toBeNull();
  expect(log.getByText("Tarih", { selector: "li" })).toBeTruthy();
});

test.each(["click", "skip", "message"])("single question closes on %s", async mode => {
  const log = await openQuestions(true);
  if (mode === "click") await userEvent.click(log.getByRole("radio", { name: "Mart" }));
  if (mode === "skip") click("Atla");
  if (mode === "message") {
    const input = screen.getByPlaceholderText("Sor ya da yaptır");
    fireEvent.change(input, { target: { value: "Sonra" } });
    fireEvent.keyDown(input, { key: "Enter" });
  }
  await log.findByText("Devam", { selector: "p" });
  expect(api.chatSend).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    text: mode === "click" ? "> Tarih\nMart" : mode === "message" ? "Sonra" : "Soruları atla. Onay gerektiren işlemleri yapmadan devam et.",
  }), expect.anything());
  expect(log.queryByRole("radio")).toBeNull();
  expect(log.queryByText("Atla")).toBeNull();
});

test("a single question can be browsed with the keyboard before sending", async () => {
  const user = userEvent.setup();
  const log = await openQuestions(true);
  await user.click(screen.getByRole("combobox", { name: "Proje" }));
  await user.click(screen.getByRole("option", { name: "Veri Bilimi" }));
  const march = log.getByRole("radio", { name: "Mart" }) as HTMLInputElement;
  march.focus();
  await user.keyboard(" ");
  expect(march.checked).toBe(true);
  expect(api.chatSend).not.toHaveBeenCalled();
  await user.click(log.getByRole("button", { name: "Gönder" }));
  await log.findByText("Devam", { selector: "p" });
  expect(api.chatSend).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    text: "> Tarih\nMart", project: { type: "project", id: demo.projects.find(item => item.name === "Veri Bilimi")!.id },
  }), expect.anything());
});

test("the area card names the stages and fields without a project link", async () => {
  api.changes = async () => [{
    ...demoHistory[1]!, id: saved.messages[1]!.change_ids[0]!, agent: "Claude Code", item: "area",
    title: "Atölye", created: true, projects: [], fields: [
      { field: "stages", old: null, new: "Başlangıç · Bitti", name: null },
      { field: "fields", old: null, new: "Şehir · Ekip", name: null },
    ],
  }];
  await earlier();
  const log = screen.getByRole("log");
  expect(log.querySelector(".history-sentence")?.textContent).toBe("Claude Code “Atölye” alanını oluşturdu");
  expect(log.querySelector(".history-title-link")).toBeNull();
  expect(within(log).getByText("Başlangıç · Bitti")).toBeTruthy();
  expect(within(log).getByText("Şehir · Ekip")).toBeTruthy();
});

test("streamed questions wait for the turn, keep the last note and accept a typed single answer", async () => {
  const answer = saved.messages[1]!;
  const questions = [{ title: "Ay", options: ["Mart", "Nisan"], multiple: false }];
  Object.assign(answer, { text: "Hazır", notes: [{ from: 0, to: 5 }], questions,
    steps: [{ tool: "ask_user", at: 5, state: "finished" }], change_ids: [] });
  let finish!: (data: Conversation) => void;
  api.chatSend = vi.fn((_, emit) => {
    emit({ type: "started", data: saved.id });
    emit({ type: "questions", data: questions });
    return new Promise<Conversation>(resolve => { finish = resolve; });
  });
  await start();
  click("Bu hafta önceliklerim neler?");
  const log = within(screen.getByRole("log"));
  const option = log.getByRole("radio", { name: "Mart" });
  expect(option.matches(":disabled")).toBe(true);
  await act(async () => finish(saved));
  expect(log.getByRole("radio", { name: "Mart" })).toBe(option);
  expect(log.getByText("Hazır", { selector: "p" }).closest(".chat-note")).toBeNull();
  expect(log.queryByText("Bir adım tamamladı")).toBeNull();
  fireEvent.change(log.getByPlaceholderText("Başka bir şey yaz"), { target: { value: "Eylül" } });
  fireEvent.click(log.getByRole("button", { name: "Gönder" }));
  expect(api.chatSend).toHaveBeenLastCalledWith(expect.objectContaining({ text: "> Ay\nEylül" }), expect.anything());
  await act(async () => finish({ ...saved, messages: [] }));
});

test("the page and strip share the conversation and preserve the old open preference", async () => {
  localStorage.setItem("pimp.settings", '{"chatOpen":false,"docked":true}');
  render(<App/>);
  const expand = await screen.findByRole("button", { name: "Sohbeti aç" });
  expect(expand.getAttribute("aria-expanded")).toBe("false");
  click("Sohbet");
  expect(button("Sohbet").getAttribute("aria-current")).toBe("page");
  expect(document.querySelector(".chat-toggle")).toBeNull();
  fireEvent.click(await screen.findByText(saved.title));
  const log = screen.getByRole("log");
  await within(log).findByText("Geri al");
  const input = screen.getByPlaceholderText("Sor ya da yaptır");
  fireEvent.change(input, { target: { value: "Keep this" } });
  fireEvent.keyDown(window, { key: "j", ctrlKey: true });
  click("Bugün");
  expect(button("Sohbeti aç").getAttribute("aria-expanded")).toBe("false");
  click("Sohbeti aç");
  expect(screen.getByRole("log")).toBe(log);
  expect(screen.getByDisplayValue("Keep this")).toBe(input);
  expect(within(log).getByText(saved.messages[0]!.text)).toBeTruthy();
  expect(localStorage.getItem("pimp.settings")).not.toContain("docked");
});

test("collapse keeps scroll position and unsent question choices", async () => {
  const scope = await openQuestions();
  const log = screen.getByRole("log");
  Object.defineProperties(log, { scrollHeight: { value: 1900 }, clientHeight: { value: 400 } });
  fireEvent.scroll(log, { target: { scrollTop: 185 } });
  fireEvent.click(scope.getByRole("checkbox", { name: "Referans" }));
  click("Sohbeti daralt");
  expect(screen.queryByRole("log")).toBeNull();
  click("Sohbeti aç");
  expect(screen.getByRole("log").scrollTop).toBe(185);
  expect(scope.getByRole("checkbox", { name: "Referans", checked: true })).toBeTruthy();
});

test("the project picker sets the first context and later chats default to General", async () => {
  api.chatSend = vi.fn(async () => saved);
  await start();
  click("Sohbet");
  const project = screen.getByLabelText("Proje");
  expect(project.textContent).toBe("Genel");
  await userEvent.click(project);
  await userEvent.click(screen.getByRole("option", { name: "Veri Bilimi" }));
  expect(project.textContent).toBe("Veri Bilimi");
  const input = screen.getByPlaceholderText("Sor ya da yaptır");
  fireEvent.change(input, { target: { value: "Draft" } });
  fireEvent.click(await screen.findByText(saved.title));
  await within(screen.getByRole("log")).findByText("Geri al");
  click("Yeni sohbet");
  expect(input).toHaveProperty("value", "Draft");
  expect(screen.getByLabelText("Proje").textContent).toBe("Veri Bilimi");
  click("Bugün");
  if (screen.queryByLabelText("Sohbeti aç")) click("Sohbeti aç");
  expect(screen.getByLabelText("Proje").textContent).toBe("Veri Bilimi");
  click("Sohbet");
  click("Sırada ne var?");
  await within(screen.getByRole("log")).findByText("Geri al");
  expect(api.chatSend).toHaveBeenCalledWith(expect.objectContaining({
    project: { type: "project", id: demo.projects.find(item => item.name === "Veri Bilimi")!.id },
  }), expect.anything());
  click("Yeni sohbet");
  expect(screen.getByLabelText("Proje").textContent).toBe("Genel");
});

const projectPicker = () => screen.getByRole("combobox", { name: "Proje" });

test("a chat started beside Harbor keeps it beside Orchard, and General stays General", async () => {
  projects = demo.projects.map((p, index) => ({ ...p, name: ["Harbor", "Orchard"][index] ?? p.name }));
  api.snapshot = async () => ({ ...demo, projects });
  const send = vi.spyOn(api, "chatSend");
  const input = await start();
  click("Projeler");
  const list = within(screen.getByRole("list", { name: "Projeler" }));
  fireEvent.click(list.getByText("Harbor"));
  await waitFor(() => expect(projectPicker().textContent).toBe("Harbor"));
  expect(screen.getByText("Sırada ne var?")).toBeTruthy();
  fireEvent.change(input, { target: { value: "Harbor plan" } });
  fireEvent.keyDown(input, { key: "Enter" });
  const harbor = (await send.mock.results[0]!.value) as Conversation;
  expect(harbor.project).toBe("Harbor");
  fireEvent.click(list.getByText("Orchard"));
  expect(projectPicker().textContent).toBe("Harbor");
  click("Önceki sohbetler");
  click("Yeni sohbet");
  expect(projectPicker().textContent).toBe("Orchard");
  click("Önceki sohbetler");
  fireEvent.click(await screen.findByRole("button", { name: /^Harbor plan/ }));
  await waitFor(() => expect(projectPicker().textContent).toBe("Harbor"));
  fireEvent.change(input, { target: { value: "Second plan" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(send.mock.calls[1]![0].project).toBeUndefined();
  const continued = (await send.mock.results[1]!.value) as Conversation;
  expect(continued.messages[2]?.context).toBe("Harbor");
  expect((await api.chatOpen(harbor.id)).project).toBe("Harbor");
  expect(within(screen.getByRole("log")).getAllByText("Harbor", { selector: "small" })).toHaveLength(1);
  click("Önceki sohbetler");
  fireEvent.click(await screen.findByText("Haftalık plan"));
  await waitFor(() => expect(projectPicker().textContent).toBe("Genel"));
  fireEvent.change(input, { target: { value: "General plan" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(send.mock.calls[2]![0].project).toBeUndefined();
  const general = (await send.mock.results[2]!.value) as Conversation;
  expect(general.messages.at(-2)?.context).toBeNull();
});

test.each(["program", "model_unavailable"] as const)("retry after %s keeps the chat project instead of the old message context", async failure => {
  saved.project = "Harbor";
  saved.project_id = null;
  saved.messages[0]!.context = "Orchard";
  saved.messages[1]!.error = failure;
  vi.spyOn(api, "chatOpen").mockResolvedValueOnce(saved);
  api.chatSend = vi.fn(async () => saved);
  await earlier();
  expect(projectPicker().textContent).toBe("Harbor");
  expect(within(screen.getByRole("log")).getByText("Orchard", { selector: "small" })).toBeTruthy();
  click("Tekrar dene");
  expect(api.chatSend).toHaveBeenCalledWith(expect.objectContaining({ id: saved.id }), expect.anything());
  expect(vi.mocked(api.chatSend).mock.calls[0]![0].project).toBeUndefined();
});

test("choices stay with their chat through a rejected send and switching during a saved turn", async () => {
  saved.project = "Harbor";
  saved.project_id = null;
  vi.spyOn(api, "chatOpen").mockResolvedValueOnce(saved);
  const send = vi.spyOn(api, "chatSend").mockRejectedValueOnce({ code: "chat_storage" });
  await earlier();
  click("Sohbet");
  const user = userEvent.setup();
  projectPicker().focus();
  await user.keyboard("{Enter}{Home}{Enter}");
  expect(projectPicker().textContent).toBe("Genel");
  fireEvent.change(screen.getByPlaceholderText("Sor ya da yaptır"), { target: { value: "A pending plan" } });
  click("Gönder");
  await screen.findByText(sendFailures.chat_storage![0]);
  expect(projectPicker().textContent).toBe("Genel");
  fireEvent.click(await screen.findByText("Ders içerikleri"));
  await waitFor(() => expect(projectPicker().textContent).toBe("Yapay Zekâ"));
  fireEvent.click(screen.getByText(saved.title));
  await waitFor(() => expect(projectPicker().textContent).toBe("Genel"));
  click("Gönder");
  expect(send.mock.calls[1]![0].project).toEqual({ type: "general" });
  expect(projectPicker().matches(":disabled")).toBe(true);
  fireEvent.click(screen.getByText("Ders içerikleri"));
  await waitFor(() => expect(projectPicker().textContent).toBe("Yapay Zekâ"));
  fireEvent.click(screen.getByText(saved.title));
  expect(projectPicker().textContent).toBe("Genel");
  const updated = (await send.mock.results[1]!.value) as Conversation;
  expect(updated.project).toBeNull();
  expect(updated.messages.at(-2)?.project_changed).toBe(true);
  expect(within(screen.getByRole("log")).getByText("Genel", { selector: "small" })).toBeTruthy();
  await waitFor(() => expect(screen.getByRole("button", { name: "Genel", expanded: true })).toBeTruthy());
  fireEvent.click(screen.getByText("Ders içerikleri"));
  await waitFor(() => expect(projectPicker().textContent).toBe("Yapay Zekâ"));
  fireEvent.click(screen.getByText(saved.title));
  await waitFor(() => expect(projectPicker().textContent).toBe("Genel"));
});

test("switching back to the first running turn keeps the selected project", async () => {
  const send = api.chatSend;
  let finish!: () => void;
  const keepRunning = new Promise<void>(resolve => { finish = resolve; });
  const pending = vi.spyOn(api, "chatSend").mockImplementation(async (request, emit) => {
    const result = await send(request, emit);
    await keepRunning;
    return result;
  });
  const input = await start();
  click("Sohbet");
  await userEvent.click(projectPicker());
  await userEvent.click(screen.getByRole("option", { name: "Veri Bilimi" }));
  fireEvent.change(input, { target: { value: "First plan" } });
  click("Gönder");
  expect(projectPicker().textContent).toBe("Veri Bilimi");
  expect(projectPicker().matches(":disabled")).toBe(true);
  fireEvent.click(await screen.findByText("Ders içerikleri"));
  await waitFor(() => expect(projectPicker().textContent).toBe("Yapay Zekâ"));
  fireEvent.click(await screen.findByRole("button", { name: /^First plan/ }));
  expect(projectPicker().textContent).toBe("Veri Bilimi");
  expect(projectPicker().matches(":disabled")).toBe(true);
  await act(async () => { finish(); await pending.mock.results[0]!.value; });
  expect(projectPicker().textContent).toBe("Veri Bilimi");
});

test("legacy messages label only the first or a different named project", async () => {
  const [user, answer] = saved.messages;
  saved.project = "Harbor";
  saved.project_id = null;
  saved.messages = ["Harbor", null, "Harbor", "Orchard", null].flatMap((context, index) => [
    { ...user!, text: "Message " + index, context }, answer!,
  ]);
  vi.spyOn(api, "chatOpen").mockResolvedValueOnce(saved);
  await earlier();
  const labels = screen.getByRole("log").querySelectorAll("small.text-right");
  expect(Array.from(labels, label => label.textContent)).toEqual(["Harbor", "Orchard"]);
});

test("a chat that continues in its project after an old mix-up shows the return", async () => {
  const [user, answer] = saved.messages;
  saved.project = "Harbor";
  saved.project_id = null;
  saved.messages = [{ context: "Harbor" }, { context: "Orchard" }, { context: null },
    { context: "Harbor", project_changed: false }, { context: "Harbor", project_changed: false },
  ].flatMap(fields => [{ ...user!, ...fields }, answer!]);
  vi.spyOn(api, "chatOpen").mockResolvedValueOnce(saved);
  await earlier();
  const labels = screen.getByRole("log").querySelectorAll("small.text-right");
  expect(Array.from(labels, label => label.textContent)).toEqual(["Harbor", "Orchard", "Harbor"]);
});

test("browse, rename, search and delete the current chat by keyboard", async () => {
  const user = userEvent.setup();
  await start();
  click("Sohbet");
  const search = screen.getByLabelText("Sohbetlerde ara");
  await screen.findByText(saved.title);
  expect(screen.getByLabelText("Yanıt bekliyor")).toBeTruthy();
  const group = button("Yapay Zekâ");
  fireEvent.click(group);
  expect(screen.queryByText(saved.title)).toBeNull();
  fireEvent.click(group);
  search.focus();
  await user.keyboard("{ArrowDown}{ArrowDown}");
  expect(document.activeElement?.textContent).toContain("Ders içerikleri");
  await user.keyboard("{ArrowUp}{Enter}");
  await within(screen.getByRole("log")).findByText("Geri al");
  const row = screen.getByText(saved.title).closest("button")!;
  expect(row.getAttribute("aria-current")).toBe("true");
  row.focus();
  await user.keyboard("{F2}");
  const name = await screen.findByLabelText("Sohbet adı");
  fireEvent.change(name, { target: { value: "İş listesi" } });
  click("Kaydet");
  await screen.findByText("İş listesi");
  expect(await api.chatOpen(saved.id)).toMatchObject({ title: "İş listesi", updated: saved.updated });
  fireEvent.change(search, { target: { value: "REFERANS TARİHİNİ" } });
  await waitFor(() => expect(screen.queryByText("Ders içerikleri")).toBeNull());
  screen.getByText("İş listesi").closest("button")!.focus();
  await user.keyboard("{Delete}");
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByText("Sil"));
  await screen.findByText("Nereden başlayalım?");
  await expect(api.chatOpen(saved.id)).rejects.toMatchObject({ code: "chat_not_found" });
});

test("the live reply stays with its conversation while another is read", async () => {
  let emit!: (event: ChatEvent) => void;
  let finish!: (result: Conversation) => void;
  api.chatSend = vi.fn((_, event) => {
    emit = event;
    event({ type: "started", data: saved.id });
    return new Promise<Conversation>(done => { finish = done; });
  });
  await earlier();
  click("Sohbet");
  const input = screen.getByPlaceholderText("Sor ya da yaptır");
  fireEvent.change(input, { target: { value: "Next question" } });
  click("Gönder");
  act(() => emit({ type: "text", data: "Part one" }));
  fireEvent.click(await screen.findByText("Ders içerikleri"));
  await screen.findByText("Başka bir sohbette yanıt hazırlanıyor.");
  expect(input).toHaveProperty("readOnly", true);
  expect(button("Gönder")).toHaveProperty("disabled", true);
  expect(screen.queryByText("Part one")).toBeNull();
  act(() => emit({ type: "text", data: " and two" }));
  fireEvent.click(screen.getByText(saved.title));
  expect(screen.getByText("Part one and two")).toBeTruthy();
  fireEvent.click(screen.getByText("Ders içerikleri"));
  await screen.findByText("Başka bir sohbette yanıt hazırlanıyor.");
  await act(async () => finish(saved));
  expect(screen.getByLabelText("Yeni yanıt")).toBeTruthy();
  expect(screen.getByText("Hangi dersleri eklemeliyim?")).toBeTruthy();
  expect(input).toHaveProperty("readOnly", false);
  fireEvent.click(screen.getByText(saved.title));
  await within(screen.getByRole("log")).findByText("Geri al");
  expect(screen.queryByLabelText("Yeni yanıt")).toBeNull();
});

test.each([
  ["tr", "Önceki sohbetler", "Geri al", "Sonradan değişti"],
  ["en", "Earlier chats", "Undo", "Changed since"],
])("long change titles keep their action and status when expanded (%s)", async (language, earlier, undo, note) => {
  const title = "W".repeat(400);
  saved.messages[1]!.change_ids = Array.from({ length: 10 }, (_, i) => i + 1);
  api.chatOpen = async () => saved;
  api.changes = async ids => ids.map(id => ({ ...demoHistory[1]!, id, title, can_undo: id !== 9 }));
  localStorage.setItem("pimp.settings", JSON.stringify({ language, chatOpen: true }));
  render(<App/>);
  fireEvent.click(await screen.findByRole("button", { name: earlier }));
  fireEvent.click(await screen.findByText(saved.title));
  const log = within(screen.getByRole("log"));
  await log.findByText(note);
  const rows = log.getAllByRole("listitem");
  expect(rows).toHaveLength(10);
  for (const row of rows.slice(0, 2)) {
    const toggle = within(row).getByRole("button", { name: new RegExp(title) });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(within(row).getByText(row === rows[0] ? undo : note)).toBeTruthy();
  }
});

test("three changes start compact with undo all first and independent disclosures", async () => {
  saved.messages[1]!.change_ids = [1, 2, 3];
  api.chatOpen = async () => saved;
  api.changes = async ids => ids.map(id => ({ ...demoHistory[1]!, id, projects: ["Project " + id],
    title: id === 2 ? "Unique" : "Same" }));
  await earlier();
  const card = document.querySelector(".chat-changes")!;
  expect(card.querySelector("button")).toBe(button("Tümünü geri al"));
  expect(card.textContent).toContain("3 değişiklik");
  expect(card.querySelector("dl")).toBeNull();
  const rows = card.querySelectorAll("button[aria-expanded]");
  expect(rows).toHaveLength(3);
  expect(rows[0]!.textContent).toContain("Project 3");
  expect(rows[2]!.textContent).toContain("Project 1");
  expect(card.textContent).not.toContain("Project 2");
  fireEvent.click(rows[1]!);
  expect(card.textContent).toContain("Project 2");
  expect(card.querySelectorAll("dl")).toHaveLength(1);
});

test("500 summaries need no conversation reads and share a single menu", async () => {
  localStorage.setItem("pimp.settings", '{"language":"en","theme":"black"}');
  api.chatList = vi.fn(async () => Array.from({ length: 500 }, (_, i) => ({
    type: "summary" as const, id: String(i), title: "Conversation " + i, project: null,
    created: 0, updated: Date.now() - i * 60000, unanswered: false,
  })));
  vi.spyOn(api, "chatOpen");
  render(<App/>);
  fireEvent.click(await screen.findByRole("button", { name: "Chat" }));
  await screen.findByText("Conversation 499");
  expect(document.querySelectorAll(".chat-item")).toHaveLength(500);
  expect(document.querySelectorAll("[data-slot=dropdown-menu-trigger]")).toHaveLength(0);
  expect(api.chatOpen).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Ask or request a change"), { target: { value: "Draft" } });
  expect(api.chatList).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "General", expanded: true })).toBeTruthy();
});

test("page switches keep the log until ready, restore each reading position and draft, and never replay old entries", async () => {
  const input = await start();
  click("Sohbet");
  const log = screen.getByRole("log");
  Object.defineProperties(log, { scrollHeight: { value: 1900 }, clientHeight: { value: 400 } });
  fireEvent.click(await screen.findByText(saved.title));
  await within(log).findByText("Geri al");
  fireEvent.scroll(log, { target: { scrollTop: 250 } });
  fireEvent.change(input, { target: { value: "Draft A" } });
  const open = api.chatOpen;
  let finish!: () => void;
  vi.spyOn(api, "chatOpen").mockImplementationOnce(id => new Promise(resolve => { finish = () => resolve(open(id)); }));
  fireEvent.click(screen.getByText("Ders içerikleri"));
  expect(log.textContent).toContain(saved.messages[0]!.text);
  expect(log.querySelector("[inert]")).toBeTruthy();
  expect(screen.queryByText("Yükleniyor…")).toBeNull();
  await act(async () => finish());
  expect(log.textContent).toContain("Hangi dersleri eklemeliyim?");
  expect(input).toHaveProperty("value", "");
  fireEvent.scroll(log, { target: { scrollTop: 470 } });
  fireEvent.change(input, { target: { value: "Draft B" } });
  fireEvent.click(screen.getByText(saved.title));
  await within(log).findByText("Geri al");
  expect(log.scrollTop).toBe(250);
  expect(log.querySelector("[data-fresh=true]")).toBeNull();
  expect(screen.getByDisplayValue("Draft A")).toBe(input);
  fireEvent.click(screen.getByText("Ders içerikleri"));
  await within(log).findByText("Hangi dersleri eklemeliyim?");
  expect(log.scrollTop).toBe(470);
  expect(screen.getByDisplayValue("Draft B")).toBe(input);
  click("Sona git");
  expect(log.scrollTop).toBe(1900);
});

test("the first page turn keeps the composer and follows new content until the reader scrolls up", async () => {
  let emit!: (event: ChatEvent) => void;
  api.chatSend = vi.fn((_, event) => {
    emit = event;
    event({ type: "started", data: saved.id });
    return new Promise<Conversation>(() => {});
  });
  const input = await start();
  click("Sohbet");
  const log = screen.getByRole("log");
  Object.defineProperties(log, { scrollHeight: { value: 1900 }, clientHeight: { value: 400 } });
  const composer = input.closest(".chat-compose");
  expect(composer?.contains(screen.getByLabelText("Proje"))).toBe(true);
  expect(log.querySelector(".brand-mark")).toBeTruthy();
  fireEvent.change(input, { target: { value: "Hello" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(log.querySelector(".brand-mark")).toBeNull();
  expect(log.querySelectorAll("[data-fresh=true]")).toHaveLength(2);
  expect(screen.getByPlaceholderText("Sor ya da yaptır").closest(".chat-compose")).toBe(composer);
  expect(document.activeElement).toBe(input);
  act(() => emit({ type: "text", data: "First" }));
  expect(log.scrollTop).toBe(1900);
  fireEvent.scroll(log, { target: { scrollTop: 300 } });
  act(() => emit({ type: "text", data: " part" }));
  expect(log.scrollTop).toBe(300);
  expect(within(log).getByText("First part")).toBeTruthy();
});

test("a reply finishing during the cross-fade is still visible when returning to its chat", async () => {
  let finish!: (result: Conversation) => void;
  api.chatSend = vi.fn((_, event) => {
    event({ type: "started", data: saved.id });
    return new Promise<Conversation>(resolve => { finish = resolve; });
  });
  await earlier();
  click("Sohbet");
  const input = screen.getByPlaceholderText("Sor ya da yaptır");
  fireEvent.change(input, { target: { value: "Follow up" } });
  click("Gönder");
  fireEvent.click(await screen.findByText("Ders içerikleri"));
  await screen.findByText("Hangi dersleri eklemeliyim?");
  let display!: () => void;
  let complete!: () => void;
  Object.defineProperty(document, "startViewTransition", { configurable: true, value: (update: () => void) => {
    display = update;
    return { ready: Promise.resolve(), finished: new Promise<void>(resolve => { complete = resolve; }) };
  } });
  try {
    fireEvent.click(screen.getByText(saved.title));
    expect(document.documentElement.dataset.chatTransition).toBe("log");
    saved.messages[1]!.text = "Arrived during switch";
    await act(async () => finish(saved));
    await act(async () => { display(); complete(); });
    expect(within(screen.getByRole("log")).getByText("Arrived during switch")).toBeTruthy();
    expect(document.documentElement.dataset.chatTransition).toBeUndefined();
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("reduced-motion") }));
    click("Bugün");
    expect(document.querySelector(".chat-panel")).toBeTruthy();
    expect(document.documentElement.dataset.chatTransition).toBeUndefined();
  } finally {
    Reflect.deleteProperty(document, "startViewTransition");
  }
});

test("a failed final read keeps the draft bound to the running chat until retry", async () => {
  let running = true;
  api.chatStatusTurn = async () => running ? { type: "running", id: saved.id } : { type: "idle" };
  vi.spyOn(api, "chatOpen").mockResolvedValueOnce(saved).mockRejectedValueOnce({ code: "chat_not_found" });
  vi.spyOn(api, "chatSend");
  localStorage.setItem("pimp.settings", '{"chatOpen":true}');
  render(<App/>);
  await screen.findByText(saved.messages[0]!.text);
  const input = screen.getByPlaceholderText("Sor ya da yaptır");
  fireEvent.change(input, { target: { value: "Private draft" } });
  running = false;
  await screen.findByText("Sohbet bulunamadı.", {}, { timeout: 2000 });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(api.chatSend).not.toHaveBeenCalled();
  expect(button("Taslağı yeni sohbete kopyala")).toBeTruthy();
  click("Tekrar dene");
  await within(screen.getByRole("log")).findByText("Geri al");
  expect(input).toHaveProperty("value", "Private draft");
  expect(api.chatOpen).toHaveBeenLastCalledWith(saved.id);
});

test("retry of a recovery read closes a turn that has since finished", async () => {
  let running = true;
  api.chatStatusTurn = async () => running ? { type: "running", id: saved.id } : { type: "idle" };
  vi.spyOn(api, "chatOpen").mockRejectedValueOnce({ code: "chat_storage" }).mockResolvedValueOnce(saved);
  localStorage.setItem("pimp.settings", '{"chatOpen":true}');
  render(<App/>);
  await screen.findByText("Sohbet okunamadı.");
  running = false;
  click("Tekrar dene");
  await screen.findByText(saved.messages[0]!.text);
  expect(screen.queryByRole("button", { name: "Durdur" })).toBeNull();
});

test.each(["Tümünü geri al", "Geri al"])("a pending %s blocks composer, question and retry sends and keeps the draft", async undo => {
  saved.messages[1]!.change_ids = [3, 4];
  saved.messages[1]!.error = "program";
  saved.messages[1]!.questions = [{ title: "When?", options: ["May", "June"], multiple: true }];
  vi.spyOn(api, "chatOpen").mockResolvedValueOnce(saved);
  let fail!: (reason: unknown) => void;
  api.apply = vi.fn<Api["apply"]>(() => new Promise((_, reject) => { fail = reject; }));
  api.chatSend = vi.fn(async () => saved);
  await earlier();
  const input = screen.getByPlaceholderText("Sor ya da yaptır");
  const log = within(screen.getByRole("log"));
  fireEvent.change(input, { target: { value: "Keep me" } });
  const target = log.getAllByRole("button", { name: undo })[0]!;
  const skip = log.getByRole("button", { name: "Atla" });
  const retry = log.getByRole("button", { name: "Tekrar dene" });
  act(() => {
    fireEvent.click(target);
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(skip);
    fireEvent.click(retry);
  });
  expect(api.apply).toHaveBeenCalledTimes(1);
  expect(api.chatSend).not.toHaveBeenCalled();
  expect(input).toHaveProperty("value", "Keep me");
  await act(async () => fail({ code: "changed_since" }));
  fireEvent.keyDown(input, { key: "Enter" });
  expect(api.chatSend).toHaveBeenCalledWith(expect.objectContaining({ text: "Keep me" }), expect.anything());
});

test("unmounting the undo card releases the guard and stops the batch", async () => {
  saved.messages[1]!.change_ids = [3, 4];
  vi.spyOn(api, "chatOpen").mockResolvedValueOnce(saved);
  let finish!: (result: null) => void;
  api.apply = vi.fn<Api["apply"]>(() => new Promise(resolve => { finish = resolve; }));
  api.chatSend = vi.fn(async () => saved);
  await earlier();
  click("Tümünü geri al");
  click("Sohbet");
  fireEvent.click(await screen.findByText("Ders içerikleri"));
  await screen.findByText("Hangi dersleri eklemeliyim?");
  const input = screen.getByPlaceholderText("Sor ya da yaptır");
  fireEvent.change(input, { target: { value: "Other chat" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(api.chatSend).toHaveBeenCalled();
  await act(async () => finish(null));
  expect(api.apply).toHaveBeenCalledTimes(1);
});

test("send acquires the undo guard before the buttons update", async () => {
  vi.spyOn(api, "chatOpen").mockResolvedValueOnce(saved);
  vi.spyOn(api, "apply");
  api.chatSend = vi.fn<Api["chatSend"]>(() => new Promise(() => {}));
  await earlier();
  const input = screen.getByPlaceholderText("Sor ya da yaptır");
  const undo = within(screen.getByRole("log")).getByRole("button", { name: "Geri al" });
  fireEvent.change(input, { target: { value: "Start" } });
  act(() => {
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(undo);
  });
  expect(api.chatSend).toHaveBeenCalledTimes(1);
  expect(api.apply).not.toHaveBeenCalled();
});

test("a failed read after restore can retry without losing the draft", async () => {
  Object.assign(api, demoChat({ allowRestore: true }));
  await earlier();
  await userEvent.click(projectPicker());
  await userEvent.click(screen.getByRole("option", { name: "Veri Bilimi" }));
  const input = screen.getByPlaceholderText("Sor ya da yaptır");
  fireEvent.change(input, { target: { value: "Keep this" } });
  vi.spyOn(api, "chatOpen").mockRejectedValueOnce({ code: "chat_storage" });
  fireEvent.click(document.querySelector(".settings-trigger")!);
  await userEvent.click(screen.getByRole("tab", { name: "Yedekler" }));
  fireEvent.click(await screen.findByText("Geri yükle"));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByText("Geri yükle"));
  fireEvent.click(await screen.findByText("Tekrar dene"));
  await screen.findByText(saved.messages[0]!.text);
  expect(input).toHaveProperty("value", "Keep this");
  expect(projectPicker().textContent).toBe("Yapay Zekâ");
  expect(api.chatOpen).toHaveBeenLastCalledWith(saved.id);
});

test("a live turn blocks undo in both chats and the assistants page", async () => {
  saved.messages[1]!.change_ids = [3, 4];
  vi.spyOn(api, "chatOpen").mockResolvedValueOnce(saved);
  api.chatSend = async (request, emit) => {
    emit({ type: "started", data: request.id! });
    return new Promise(() => {});
  };
  await earlier();
  fireEvent.change(screen.getByPlaceholderText("Sor ya da yaptır"), { target: { value: "Start" } });
  click("Gönder");
  expect(button("Tümünü geri al")).toHaveProperty("disabled", true);
  click("Sohbet");
  const other = (await api.chatList())[1]!;
  const second = await api.chatOpen(other.id!);
  second.messages[1]!.change_ids = [3, 4];
  vi.mocked(api.chatOpen).mockResolvedValueOnce(second);
  fireEvent.click(await screen.findByText("Ders içerikleri"));
  await screen.findByText(/Başka bir sohbette/);
  for (const b of await screen.findAllByRole("button", { name: /geri al/i })) {
    expect(b).toHaveProperty("disabled", true);
    expect(b.title).toBeTruthy();
  }
  click("Yapay zekâ");
  const page = within(document.querySelector<HTMLElement>(".assistants")!);
  for (const b of await page.findAllByText("Geri al")) expect(b).toHaveProperty("disabled", true);
});

test("answers stay with the question across chats, panel and page", async () => {
  saved.messages[1]!.questions = [{ title: "When?\r\nWhich month?", options: ["May", "June"], multiple: true }];
  vi.spyOn(api, "chatOpen").mockResolvedValueOnce(saved);
  await earlier();
  fireEvent.click(screen.getByLabelText("May"));
  fireEvent.change(screen.getByPlaceholderText("Başka bir şey yaz"), { target: { value: "July" } });
  click("Sohbet");
  fireEvent.click(await screen.findByText("Ders içerikleri"));
  await screen.findByText("Hangi dersleri eklemeliyim?");
  vi.mocked(api.chatOpen).mockResolvedValueOnce(saved);
  fireEvent.click(screen.getByText(saved.title));
  expect(await screen.findByDisplayValue("July")).toBeTruthy();
  expect(screen.getByLabelText("May")).toHaveProperty("checked", true);
  vi.spyOn(api, "chatSend").mockRejectedValueOnce({ code: "chat_busy" });
  fireEvent.click(within(screen.getByRole("log")).getByText("Gönder"));
  await screen.findByRole("alert");
  expect(api.chatSend).toHaveBeenCalledWith(expect.objectContaining({ text: "> When?\n> Which month?\nMay, July" }), expect.anything());
});

test("keyboard dialogs return focus to this or the next row", async () => {
  const user = userEvent.setup();
  await start();
  click("Sohbet");
  const row = (await screen.findByText(saved.title)).closest("button")!;
  row.focus();
  for (const key of ["F2", "Delete"]) {
    await user.keyboard("{" + key + "}{Escape}");
    await waitFor(() => expect(document.activeElement === row).toBe(true));
  }
  await user.keyboard("{Delete}");
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByText("Sil"));
  const next = screen.getByText("Ders içerikleri").closest("button");
  await waitFor(() => expect(document.activeElement === next).toBe(true));
});

test("only the latest pending search runs after a slow scan", async () => {
  const list = await api.chatList();
  let finish!: () => void;
  api.chatList = vi.fn(async query => {
    if (query === "a") await new Promise<void>(resolve => { finish = resolve; });
    return query === "abc" ? list.slice(1) : list;
  });
  await start();
  click("Sohbet");
  await screen.findByText(saved.title);
  const input = screen.getByLabelText("Sohbetlerde ara");
  for (const value of ["a", "ab", "abc"]) {
    fireEvent.change(input, { target: { value } });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
  }
  expect(api.chatList).toHaveBeenCalledTimes(2);
  expect(vi.mocked(api.chatList).mock.calls[1]![1]?.aborted).toBe(true);
  await act(async () => finish());
  expect(api.chatList).toHaveBeenCalledTimes(3);
  expect(screen.queryByText(saved.title)).toBeNull();
});

test("a failed open during recovery keeps undo disabled until the turn ends", async () => {
  api.chatStatusTurn = async () => ({ type: "running", id: saved.id });
  vi.spyOn(api, "chatOpen").mockRejectedValueOnce({ code: "chat_storage" });
  localStorage.setItem("pimp.settings", '{"chatOpen":true}');
  render(<App/>);
  await screen.findByText("Sohbet okunamadı.");
  click("Yapay zekâ");
  const page = within(document.querySelector<HTMLElement>(".assistants")!);
  for (const b of await page.findAllByText("Geri al")) expect(b).toHaveProperty("disabled", true);
});

const fileInput = () => document.querySelector<HTMLInputElement>('.chat input[type="file"]')!;
const textFile = (name: string) => new File(["fictional content"], name, { type: "text/plain" });
const pickFiles = (...files: File[]) => fireEvent.change(fileInput(), { target: { files } });

test("hiding the page list preserves the conversation and the list state", async () => {
  const list = await api.chatList();
  api.chatList = vi.fn(async () => list);
  await start();
  click("Sohbet");
  const row = (await screen.findByText(saved.title)).closest("button")!;
  fireEvent.click(row);
  const log = screen.getByRole("log");
  await within(log).findByText(saved.messages[0]!.text);
  const draft = screen.getByPlaceholderText("Sor ya da yaptır");
  fireEvent.change(draft, { target: { value: "Fictional draft" } });
  await userEvent.click(projectPicker());
  await userEvent.click(screen.getByRole("option", { name: "Genel" }));
  pickFiles(textFile("fictional notes.txt"));
  await screen.findByRole("button", { name: "fictional notes.txt dosyasını kaldır" });

  const search = screen.getByRole("textbox", { name: "Sohbetlerde ara" });
  fireEvent.change(search, { target: { value: "fictional search" } });
  await waitFor(() => expect(api.chatList).toHaveBeenLastCalledWith("fictional search", expect.anything()));
  const group = button("Yapay Zekâ");
  click("Veri Bilimi");
  const listScroll = group.closest<HTMLElement>(".overflow-auto")!;
  listScroll.scrollTop = 31;
  Object.defineProperties(log, { scrollHeight: { value: 900 }, clientHeight: { value: 300 } });
  log.scrollTop = 125;
  fireEvent.scroll(log);

  await userEvent.click(button("Sohbet listesini gizle"));
  const show = button("Sohbet listesini göster");
  expect(show.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(show);
  expect(screen.queryByRole("textbox", { name: "Sohbetlerde ara" })).toBeNull();
  expect(search.closest("[inert]")).toBeTruthy();
  expect(log.scrollTop).toBe(125);
  expect(draft).toHaveProperty("value", "Fictional draft");
  expect(projectPicker().textContent).toBe("Genel");
  expect(button("fictional notes.txt dosyasını kaldır")).toBeTruthy();

  await userEvent.keyboard("{Enter}");
  const hide = button("Sohbet listesini gizle");
  expect(hide.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(hide);
  expect(row.getAttribute("aria-current")).toBe("true");
  expect(search).toHaveProperty("value", "fictional search");
  expect(group.getAttribute("aria-expanded")).toBe("true");
  expect(button("Veri Bilimi").getAttribute("aria-expanded")).toBe("false");
  expect(listScroll.scrollTop).toBe(31);
  expect(log.scrollTop).toBe(125);
});

test("the page list setting survives remount and defaults to visible for an invalid value", async () => {
  localStorage.setItem("pimp.settings", JSON.stringify({ language: "en", chatListHidden: "true" }));
  const app = render(<App/>);
  fireEvent.click(await screen.findByRole("button", { name: "Chat" }));
  click("Hide chat list");
  app.unmount();

  render(<App/>);
  fireEvent.click(await screen.findByRole("button", { name: "Chat" }));
  expect(button("Show chat list").title).toBe("Show chat list");
});

test("starting a new chat from the page toolbar keeps the list hidden", async () => {
  await earlier();
  click("Sohbet");
  click("Sohbet listesini gizle");
  click("Yeni sohbet");
  await screen.findByText("Nereden başlayalım?");
  expect(button("Sohbet listesini göster")).toBeTruthy();
  expect(screen.queryByRole("textbox", { name: "Sohbetlerde ara" })).toBeNull();
});

test("the hidden page list shows activity from a reply in another chat", async () => {
  let finish!: (result: Conversation) => void;
  api.chatSend = (_, emit) => {
    emit({ type: "started", data: saved.id });
    return new Promise(resolve => { finish = resolve; });
  };
  await earlier();
  click("Sohbet");
  fireEvent.change(screen.getByPlaceholderText("Sor ya da yaptır"), { target: { value: "Fictional question" } });
  click("Gönder");
  fireEvent.click(await screen.findByText("Ders içerikleri"));
  await screen.findByText("Hangi dersleri eklemeliyim?");
  click("Sohbet listesini gizle");
  const toolbar = within(button("Sohbet listesini göster").parentElement!);
  expect(toolbar.getByRole("status", { name: "Yanıtlıyor" })).toBeTruthy();
  await act(async () => finish(saved));
  expect(toolbar.getByRole("status", { name: "Yeni yanıt" })).toBeTruthy();
});

test("the paperclip opens the picker by keyboard and a ready file can be sent on its own", async () => {
  const defaultAttach = api.chatAttach;
  let stage!: () => Promise<void>;
  api.chatAttach = vi.fn<Api["chatAttach"]>(frame => new Promise(resolve => { stage = async () => resolve(await defaultAttach(frame)); }));
  api.chatSend = vi.fn(async () => saved);
  const input = await start();
  const picker = vi.spyOn(fileInput(), "click");
  const clip = button("Dosya ekle");
  clip.focus();
  await userEvent.keyboard("{Enter}");
  expect(picker).toHaveBeenCalledOnce();
  pickFiles(textFile("fictional guide.dat"));
  await waitFor(() => expect(api.chatAttach).toHaveBeenCalledOnce());
  expect(screen.getByText("Hazırlanıyor…")).toBeTruthy();
  expect(button("Gönder")).toHaveProperty("disabled", true);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(api.chatSend).not.toHaveBeenCalled();
  await act(async () => { await stage(); });
  expect(button("Gönder")).toHaveProperty("disabled", false);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(api.chatSend).toHaveBeenCalledWith(expect.objectContaining({ text: "", attachments: [expect.any(String)] }), expect.anything());
});

test("only file drags are intercepted and the hint stays over the chat", async () => {
  const attach = vi.spyOn(api, "chatAttach");
  const input = await start();
  const chat = input.closest("section.chat")!;
  const outside = document.querySelector(".rail")!;
  const fileDrop = { types: ["Files"], dropEffect: "none", files: [textFile("dropped.txt")] };
  expect(fireEvent.dragOver(outside, { dataTransfer: fileDrop })).toBe(false);
  expect(fireEvent.drop(outside, { dataTransfer: fileDrop })).toBe(false);
  expect(attach).not.toHaveBeenCalled();
  expect(screen.queryByText("Dosyaları sohbete bırak.")).toBeNull();
  const cardData = { types: ["text/plain"], files: [] };
  expect(fireEvent.dragOver(outside, { dataTransfer: cardData })).toBe(true);
  expect(fireEvent.drop(chat, { dataTransfer: cardData })).toBe(true);
  fireEvent.dragEnter(chat, { dataTransfer: fileDrop });
  expect(within(chat as HTMLElement).getByText("Dosyaları sohbete bırak.")).toBeTruthy();
  fireEvent.dragLeave(chat, { dataTransfer: fileDrop });
  expect(screen.queryByText("Dosyaları sohbete bırak.")).toBeNull();
  fireEvent.dragEnter(chat, { dataTransfer: fileDrop });
  fireEvent.drop(chat, { dataTransfer: fileDrop });
  await screen.findByText("Metin dosyası", { exact: false });
  expect(screen.getByText("dropped.txt")).toBeTruthy();
  expect(screen.queryByText("Dosyaları sohbete bırak.")).toBeNull();
});

test("a pasted picture is redrawn and opens in an Escape-dismissible dialog", async () => {
  const jpeg = [0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9];
  const decode = vi.fn(async () => ({ width: 3000, height: 1500, close: vi.fn() }));
  const imageURL = vi.fn(() => "blob:fictional-photo");
  const revoke = vi.fn();
  vi.stubGlobal("createImageBitmap", decode);
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = imageURL;
    static revokeObjectURL = revoke;
  });
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(callback => {
    callback(new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }));
  });
  const input = await start();
  expect(fireEvent.paste(input, { clipboardData: { files: [] } })).toBe(true);
  expect(fireEvent.paste(input, { clipboardData: {
    files: [], items: [{ kind: "file", type: "image/jpeg",
      getAsFile: () => new File([new Uint8Array(jpeg), "fictional metadata"], "clipboard.jpg", { type: "image/jpeg" }) }],
  } })).toBe(false);
  const preview = await screen.findByRole("button", { name: "clipboard.jpg dosyasını büyüt" });
  expect(decode).toHaveBeenCalledWith(expect.anything(), { imageOrientation: "from-image" });
  expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 2000, 1000);
  preview.focus();
  await userEvent.keyboard("{Enter}");
  expect(within(screen.getByRole("dialog", { name: "clipboard.jpg" })).getByRole("img")).toBeTruthy();
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(preview));
  const discard = vi.spyOn(api, "chatDiscard");
  click("clipboard.jpg dosyasını kaldır");
  expect(discard).toHaveBeenCalledOnce();
  expect(revoke).toHaveBeenCalledWith("blob:fictional-photo");
  expect(document.activeElement).toBe(input);
});

test("a pending upload remains in its original draft when switching chats or collapsing", async () => {
  const underlying = api.chatAttach;
  let ready!: () => Promise<void>;
  api.chatAttach = vi.fn<Api["chatAttach"]>(frame => new Promise(resolve => { ready = async () => resolve(await underlying(frame)); }));
  await earlier();
  pickFiles(textFile("saved draft.txt"));
  await waitFor(() => expect(api.chatAttach).toHaveBeenCalledOnce());
  click("Sohbeti daralt");
  click("Sohbeti aç");
  expect(screen.getByText("Hazırlanıyor…")).toBeTruthy();
  click("Sohbet");
  fireEvent.click(await screen.findByText("Ders içerikleri"));
  await screen.findByText("Hangi dersleri eklemeliyim?");
  await act(async () => { await ready(); });
  expect(screen.queryByText("saved draft.txt")).toBeNull();
  fireEvent.click(screen.getByText(saved.title));
  await screen.findByText("saved draft.txt");
  expect(screen.queryByText("Hazırlanıyor…")).toBeNull();
});

test("files are staged one at a time and a removed in-flight file is discarded on arrival", async () => {
  const underlying = api.chatAttach;
  let ready!: () => Promise<void>;
  const discard = vi.spyOn(api, "chatDiscard");
  api.chatAttach = vi.fn<Api["chatAttach"]>(frame => new Promise(resolve => { ready = async () => resolve(await underlying(frame)); }));
  await start();
  pickFiles(textFile("first.txt"), textFile("second.txt"));
  await waitFor(() => expect(api.chatAttach).toHaveBeenCalledTimes(1));
  click("first.txt dosyasını kaldır");
  expect(api.chatAttach).toHaveBeenCalledTimes(1);
  await act(async () => { await ready(); });
  await waitFor(() => expect(api.chatAttach).toHaveBeenCalledTimes(2));
  expect(discard).toHaveBeenCalledOnce();
  await act(async () => { await ready(); });
  expect(screen.getByText("second.txt")).toBeTruthy();
  expect(screen.queryByText("first.txt")).toBeNull();
});

test.each(["file_rejected", "model_unavailable"] as const)("restores files on %s and uses Send when the draft changes", async error => {
  const underlying = api.chatAttach;
  const staged: string[] = [];
  api.chatAttach = async frame => {
    const file = await underlying(frame);
    staged.push(file.id);
    return file;
  };
  api.chatDiscard = vi.fn(async () => { throw { code: "chat_attachment", reason: "not_staged" }; });
  api.chatSend = vi.fn<Api["chatSend"]>(async (request, onEvent) => {
    const attachments = staged.flatMap((id, i) => request.attachments?.includes(id)
      ? [{ id, name: ["try.txt", "remove.txt", "replacement.txt"][i]!, kind: "text" as const, media_type: "text/plain", size: 17, pages: null }] : []);
    onEvent({ type: "started", data: saved.id });
    return { ...saved, messages: [{ ...saved.messages[0]!, text: request.text, attachments }, { ...saved.messages[1]!, error }] };
  });
  const input = await start();
  pickFiles(textFile("try.txt"), textFile("remove.txt"));
  fireEvent.change(input, { target: { value: "First question" } });
  await waitFor(() => expect(button("Gönder")).toHaveProperty("disabled", false));
  click("Gönder");
  await screen.findByText(failures[error][0]);
  expect(screen.getAllByRole("button", { name: "try.txt dosyasını kaldır" })).toHaveLength(1);
  expect(button("Tekrar dene")).toHaveProperty("disabled", false);
  click("remove.txt dosyasını kaldır");
  expect(screen.queryByRole("button", { name: "Tekrar dene" })).toBeNull();
  pickFiles(textFile("replacement.txt"));
  await waitFor(() => expect(button("Gönder")).toHaveProperty("disabled", false));
  expect(screen.queryByRole("button", { name: "Tekrar dene" })).toBeNull();
  click("Gönder");
  await waitFor(() => expect(api.chatSend).toHaveBeenCalledTimes(2));
  expect(api.chatSend).toHaveBeenLastCalledWith(expect.objectContaining({ attachments: [staged[0], staged[2]] }), expect.anything());
  await screen.findByRole("button", { name: "try.txt dosyasını kaldır" });
  expect(screen.queryByRole("button", { name: "remove.txt dosyasını kaldır" })).toBeNull();
  expect(screen.queryByText("Bu dosya bir sohbette kayıtlı.")).toBeNull();
});

test("an earlier file rejection allows retrying a text-only message", async () => {
  api.chatSend = vi.fn<Api["chatSend"]>(async (request, onEvent) => {
    onEvent({ type: "started", data: saved.id });
    return { ...saved, messages: [{ ...saved.messages[0]!, text: request.text },
      { ...saved.messages[1]!, error: "file_rejected", notices: ["earlier_files_rejected"] }] };
  });
  const input = await start();
  fireEvent.change(input, { target: { value: "First question" } });
  click("Gönder");
  await screen.findByText(notices.earlier_files_rejected[0]);
  click("Tekrar dene");
  expect(api.chatSend).toHaveBeenCalledTimes(2);
  expect(api.chatSend).toHaveBeenLastCalledWith(expect.objectContaining({ text: "First question" }), expect.anything());
});

test("an offscreen preview is freed after its dialog closes and loaded again on return", async () => {
  let intersect!: (inRange: boolean) => void;
  const disconnect = vi.fn();
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: IntersectionObserverCallback) {
      intersect = isIntersecting => callback([{ isIntersecting } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    }
    observe() {}
    disconnect = disconnect;
  });
  const revoke = vi.fn();
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = vi.fn(() => "blob:fictional-preview");
    static revokeObjectURL = revoke;
  });
  saved.messages[0]!.attachments = [{ id: "fixture", name: "preview.jpg", size: 4, kind: "image", media_type: "image/jpeg", pages: null }];
  const open = api.chatOpen;
  api.chatOpen = id => id === saved.id ? Promise.resolve(saved) : open(id);
  api.chatAttachment = vi.fn(async () => new ArrayBuffer(4));
  await earlier();
  expect(api.chatAttachment).not.toHaveBeenCalled();
  act(() => intersect(true));
  fireEvent.click(await screen.findByRole("button", { name: "preview.jpg dosyasını büyüt" }));
  act(() => intersect(false));
  expect(revoke).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog", { name: "preview.jpg" })).toBeTruthy();
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:fictional-preview"));
  expect(disconnect).not.toHaveBeenCalled();
  act(() => intersect(true));
  await screen.findByRole("button", { name: "preview.jpg dosyasını büyüt" });
  expect(api.chatAttachment).toHaveBeenCalledTimes(2);
});

test("copying from a missing chat moves its staged file to the new draft", async () => {
  let running = true;
  api.chatStatusTurn = async () => running ? { type: "running", id: saved.id } : { type: "idle" };
  vi.spyOn(api, "chatOpen").mockResolvedValueOnce(saved).mockRejectedValueOnce({ code: "chat_not_found" });
  localStorage.setItem("pimp.settings", '{"chatOpen":true}');
  const discard = vi.spyOn(api, "chatDiscard");
  render(<App/>);
  await screen.findByText(saved.messages[0]!.text);
  pickFiles(textFile("recover.txt"));
  await screen.findByText("Metin dosyası", { exact: false });
  running = false;
  await screen.findByText("Sohbet bulunamadı.", {}, { timeout: 2000 });
  click("Taslağı yeni sohbete kopyala");
  await screen.findByText("Nereden başlayalım?");
  expect(button("recover.txt dosyasını kaldır")).toBeTruthy();
  expect(discard).not.toHaveBeenCalled();
});

test("over-limit files show an error before IPC and can be removed to send the remaining draft", async () => {
  const attach = vi.spyOn(api, "chatAttach");
  const input = await start();
  pickFiles(new File([new Uint8Array(20_000_001)], "oversized.pdf"));
  const error = await screen.findByRole("alert");
  expect(error.textContent).toMatch(/Boyut sınırı/);
  expect(attach).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "Send without file" } });
  expect(button("Gönder")).toHaveProperty("disabled", true);
  click("oversized.pdf dosyasını kaldır");
  expect(button("Gönder")).toHaveProperty("disabled", false);
});

test("the composer explains the Codex page limit and charges for replay once", async () => {
  localStorage.setItem("pimp.settings", JSON.stringify({ backend: "codex" }));
  api.chatStatus = async backend => backend.endsWith("_api") ? { type: "api_ready" } : { type: "ready", data: "test" };
  api.chatAttach = vi.fn(async () => ({
    id: "fictional-pdf", name: "guide.pdf", kind: "pdf" as const, media_type: "application/pdf", size: 48, pages: 21,
  }));
  api.chatAttachment = vi.fn(async () => { throw { code: "chat_attachment", reason: "no_preview" }; });
  await start();
  pickFiles(textFile("fictional upload"));
  await screen.findByText(/Codex, PDF’lerin ilk sayfalarından/);
  await userEvent.click(screen.getByLabelText("Asistan"));
  await userEvent.click(screen.getByRole("option", { name: "OpenAI API · ücretli" }));
  expect(screen.getAllByText(/API, bu sohbetteki dosyaları/)).toHaveLength(1);
  expect(screen.queryByText(/Codex, PDF’lerin ilk sayfalarından/)).toBeNull();
});

test("the project picker distinguishes same-named projects by area and sends the selected ID", async () => {
  const first = demo.projects[0]!;
  const second = demo.projects[1]!;
  const third = demo.projects[2]!;
  const areas = [{ ...demo.areas[0]!, name: "Coast" }, { ...demo.areas[0]!, id: 2, name: "Inland" }];
  projects = [{ ...first, name: "Harbor" }, { ...second, area_id: 2, name: "Harbor" }, { ...third, name: "Harbor" }];
  api.snapshot = async () => ({ ...demo, areas, projects });
  const send = vi.spyOn(api, "chatSend");
  const input = await start();
  await userEvent.click(projectPicker());
  expect(screen.getByRole("option", { name: "Harbor · Coast #" + first.id })).toBeTruthy();
  expect(screen.getByRole("option", { name: "Harbor · Coast #" + third.id })).toBeTruthy();
  await userEvent.click(screen.getByRole("option", { name: "Harbor · Inland" }));
  expect(projectPicker().textContent).toBe("Harbor · Inland");
  fireEvent.change(input, { target: { value: "Plan the fictional harbor" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(send.mock.calls[0]![0].project).toEqual({ type: "project", id: second.id });
  expect(await send.mock.results[0]!.value).toMatchObject({ project: "Harbor", project_id: second.id });
});

test("the project picker shows the current name of a saved project after a rename", async () => {
  projects = demo.projects.map(project => project.id === saved.project_id
    ? { ...project, name: "North Harbor" } : project);
  api.snapshot = async () => ({ ...demo, projects });
  await earlier();
  expect(projectPicker().textContent).toBe("North Harbor");
  expect(screen.queryByText("Proje hafızası kullanılamıyor.")).toBeNull();
});

test("the project picker keeps the stored name and shows a quiet memory notice when unresolved", async () => {
  projects = demo.projects.filter(project => project.id !== saved.project_id);
  api.snapshot = async () => ({ ...demo, projects });
  await earlier();
  expect(projectPicker().textContent).toBe(saved.project);
  expect(screen.getByText("Proje hafızası kullanılamıyor.")).toBeTruthy();
  await userEvent.click(projectPicker());
  await userEvent.click(screen.getByRole("option", { name: "Genel" }));
  expect(screen.queryByText("Proje hafızası kullanılamıyor.")).toBeNull();
});

function memoryProposal() {
  const fields = { kind: "decision" as const, text: "Use metric units", project_id: saved.project_id,
    reason: "Lab convention", decided_on: "2031-01-01" };
  return { id: "proposal", fields, project_name: saved.project, before: { ...fields, id: 1, enabled: true, text: "Use feet" },
    outcome: "open" as const, issue: null, saved: null };
}

test("an older proposal saves once by ID and offers undo for the final text", async () => {
  const user = userEvent.setup();
  const proposal = memoryProposal();
  saved.messages[1]!.proposal = proposal;
  saved.messages.push(saved.messages[0]!, { ...saved.messages[1]!, proposal: undefined, change_ids: [] });
  api.chatOpen = async () => saved;
  let finish!: (value: Awaited<ReturnType<Api["chatProposal"]>>) => void;
  api.chatProposal = vi.fn<Api["chatProposal"]>().mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  await earlier();
  const card = within(screen.getByRole("region", { name: "Hafıza önerisi" }));
  expect(card.getByText(/Use feet/)).toBeTruthy();
  expect(card.getByText("Lab convention")).toBeTruthy();
  expect(card.getByText(/Karar/).textContent).toContain(saved.project);
  const save = card.getByRole("button", { name: "Kaydet" });
  save.focus();
  await user.keyboard("{Enter}");
  fireEvent.click(save);
  expect(api.chatProposal).toHaveBeenCalledTimes(1);
  expect(api.chatProposal).toHaveBeenCalledWith(saved.id, proposal.id, { type: "save", as_new: false });
  await act(async () => finish({ ...proposal, outcome: "saved", saved: { ...proposal.before, text: "Saved version" } }));
  const line = screen.getByText("Saved version").closest('[role="status"]')!;
  fireEvent.click(within(line as HTMLElement).getByRole("button", { name: "Geri al" }));
  await act(async () => finish({ ...proposal, outcome: "undone" }));
  expect(await screen.findByText("Hafıza kaydı geri alındı.")).toBeTruthy();
});

test("a proposal can be edited while questions remain available", async () => {
  const proposal = memoryProposal();
  saved.messages[1]!.proposal = proposal;
  api.chatProposal = vi.fn<Api["chatProposal"]>().mockResolvedValue({
    ...proposal, outcome: "saved", saved: { ...proposal.before, text: "Edited" },
  });
  const log = await openQuestions(true);
  const card = within(log.getByRole("region", { name: "Hafıza önerisi" }));
  fireEvent.click(card.getByRole("button", { name: "Düzenle" }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByLabelText("Metin"), { target: { value: "Edited" } });
  fireEvent.click(dialog.getByRole("button", { name: "Kaydet" }));
  expect(await log.findByText("Edited")).toBeTruthy();
  expect(api.chatProposal).toHaveBeenCalledWith(saved.id, proposal.id,
    { type: "save", as_new: false, fields: { ...proposal.fields, text: "Edited" } });
  expect(log.getByRole("radio", { name: "Mart" })).toBeTruthy();
  expect(api.chatSend).not.toHaveBeenCalled();
});

test("skipping leaves a quiet line and the memory page can clear the count", async () => {
  const proposal = memoryProposal();
  saved.messages[1]!.proposal = proposal;
  api.chatOpen = async () => saved;
  api.chatProposal = vi.fn<Api["chatProposal"]>().mockResolvedValue({ ...proposal, outcome: "skipped" });
  api.memorySkipCount = vi.fn().mockResolvedValueOnce(1).mockResolvedValue(0);
  api.clearMemorySkips = vi.fn(async () => {});
  await earlier();
  click("Atla");
  expect(await screen.findByText("Öneri atlandı.")).toBeTruthy();
  expect(screen.queryByText("Lab convention")).toBeNull();
  click("Ayarlar");
  fireEvent.click(await screen.findByRole("tab", { name: "Hafıza" }));
  expect(await screen.findByText("Atlanan öneriler: 1")).toBeTruthy();
  click("Atlanan önerileri temizle");
  await waitFor(() => expect(screen.queryByText("Atlanan öneriler: 1")).toBeNull());
  expect(api.clearMemorySkips).toHaveBeenCalledOnce();
});
