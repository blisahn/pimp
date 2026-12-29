import { afterEach, expect, test, vi } from "vitest";
import type { ChatEvent } from "./chat";
import { loadApi } from "./api";
import { packAttachment } from "./attachmentFrame";

afterEach(() => vi.useRealTimers());

test("opens the fictional chat and resolves its change card", async () => {
  const api = await loadApi();
  const [entry] = await api.chatList();
  if (entry?.type !== "summary") throw new Error("Demo conversation missing");
  const conversation = await api.chatOpen(entry.id);
  const answer = conversation.messages[1]!;
  expect(answer.steps).toEqual([{ at: 0, tool: "save_deadline", state: "finished" }]);
  expect(answer.text).toContain("[Başvuru kılavuzu](https://example.org/basvuru-kilavuzu)");
  const changes = await api.changes([...answer.change_ids, -1]);
  expect(changes).toEqual([expect.objectContaining({ title: "Referans", can_undo: true })]);
  await api.apply({ type: "undo_change", id: changes[0]!.id });
  expect(await api.changes(answer.change_ids)).toEqual([expect.objectContaining({ undone: true })]);
});

test("starts with an id, streams in chunks and saves the conversation", async () => {
  vi.useFakeTimers();
  const api = await loadApi();
  const initial = await api.chatList();
  const events: ChatEvent[] = [];
  const pending = api.chatSend({ backend: "codex", text: "Referans tarihini ekle." }, event => events.push(event));
  expect(events.map(event => event.type)).toEqual(["started"]);
  await expect(api.chatSend({ backend: "codex", text: "Bir soru daha" }, vi.fn())).rejects.toMatchObject({ code: "chat_busy" });
  await expect(api.restoreBackup("2027-02-03")).rejects.toMatchObject({ code: "chat_busy" });
  await vi.runAllTimersAsync();
  const conversation = await pending;
  expect(events[0]).toEqual({ type: "started", data: conversation.id });
  expect(events.filter(e => e.type !== "text").map(e => e.type)).toEqual([
    "started", "note", "note", "step_started", "step_finished", "step_started", "step_finished", "note", "note", "done",
  ]);
  expect(await api.chatList()).toHaveLength(initial.length + 1);
  expect(await api.chatOpen(conversation.id)).toEqual(conversation);
  expect(await api.chatStatusTurn()).toEqual({ type: "idle" });
});

test("can cancel after the change commits and keeps its card", async () => {
  vi.useFakeTimers();
  const api = await loadApi();
  const events: ChatEvent[] = [];
  const pending = api.chatSend({ backend: "anthropic_api", text: "Tarihi ekle." }, event => events.push(event));
  await vi.advanceTimersByTimeAsync(2100);
  expect(await api.chatStatusTurn()).toMatchObject({ type: "running" });
  await api.chatCancel();
  await vi.runAllTimersAsync();
  const conversation = await pending;
  const answer = conversation.messages[1]!;
  expect(events.at(-1)).toEqual({ type: "failed", data: "cancelled" });
  expect(answer.error).toBe("cancelled");
  expect(await api.changes(answer.change_ids)).toHaveLength(1);
  await expect(api.chatDelete(conversation.id)).resolves.toEqual({ remaining_programs: [], remaining_files: false });
  await expect(api.chatOpen(conversation.id)).rejects.toMatchObject({ code: "chat_not_found" });
});

test("the corrected answer replaces streamed text in storage", async () => {
  vi.useFakeTimers();
  const { demoChat } = await import("./demo-chat");
  const api = demoChat({ correctedText: "Corrected" });
  const events: ChatEvent[] = [];
  const pending = api.chatSend({ backend: "codex", text: "Question" }, e => events.push(e));
  await vi.runAllTimersAsync();
  const conversation = await pending;
  expect(events.at(-2)).toEqual({ type: "text_replaced", data: ["Corrected", conversation.messages[1]!.steps, []] });
  expect((await api.chatOpen(conversation.id)).messages.at(-1)?.text).toBe("Corrected");
});

test("planning demo asks two questions and continues after a reply", async () => {
  vi.useFakeTimers();
  const api = await loadApi();
  const events: ChatEvent[] = [];
  const pending = api.chatSend({ backend: "codex", text: "Bu hafta önceliklerim neler?" }, e => events.push(e));
  await vi.runAllTimersAsync();
  const { id } = await pending;
  expect(events.map(e => e.type)).toEqual(["started", "questions", "done"]);
  expect((await api.chatOpen(id)).messages[1]?.questions).toHaveLength(2);
  const text = "Tarih: Mart 2027\nBelgeler: Referans";
  const next = api.chatSend({ id, text, backend: "claude" }, vi.fn());
  await vi.runAllTimersAsync();
  const { messages } = await next;
  expect(messages[2]?.text).toBe(text);
  expect(messages[3]?.text).toContain("ilk adım");
  expect(messages[3]?.questions).toEqual([]);
});

test("the demo keeps file-only chats and searchable names, and releases sent previews on deletion", async () => {
  const demo = await loadApi();
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9]);
  const photo = await demo.chatAttach(packAttachment("fictional photo.jpg", jpeg));
  const guide = await demo.chatAttach(packAttachment("fictional reading.txt", new TextEncoder().encode("fictional content")));
  const chat = await demo.chatSend({ text: "", backend: "codex", attachments: [photo.id, guide.id] }, event => {
    if (event.type === "started") void demo.chatCancel();
  });
  expect(chat.title).toBe(photo.name);
  expect((await demo.chatOpen(chat.id)).messages[0]?.attachments).toEqual([photo, guide]);
  expect(await demo.chatList("fictional reading")).toEqual([expect.objectContaining({ id: chat.id })]);
  expect([...new Uint8Array(await demo.chatAttachment(photo.id))]).toEqual([...jpeg]);
  await expect(demo.chatDiscard(photo.id)).rejects.toMatchObject({ reason: "not_staged" });
  await demo.chatDelete(chat.id);
  await expect(demo.chatAttachment(photo.id)).rejects.toMatchObject({ reason: "missing" });
});
