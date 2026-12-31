import { matcher } from "./text";
import catalog from "../../chat/model-catalog.json";
import type { Api } from "./api";
import type { ApiBackend, ApiModels, Attachment, ChatMessage, Conversation, InstalledBackend } from "./chat";
import { demo, demoHistory } from "./demo";
import type { Change, Project } from "./model";
import { attachmentError, attachmentLimits as limits, attachmentName, attachmentType, checkText, unpackAttachment } from "./attachmentFrame";
import { currentMessages } from "./i18n/messages";

const models = catalog as ApiModels[];
const fragments = [
  "Referans tarihini 15 Ocak 2027 olarak kaydettim. ",
  "[Başvuru kılavuzu](https://example.org/basvuru-kilavuzu)",
];
const starterId = "00000000-0000-4000-8000-000000000001";

function message(role: ChatMessage["role"], text: string, context: string | null = null): ChatMessage {
  return { role, text, context, backend: null, model: null, error: null, steps: [], notes: [], questions: [], notices: [], change_ids: [] };
}

interface DemoOptions {
  damaged?: boolean;
  remaining?: InstalledBackend[];
  correctedText?: string;
  allowRestore?: boolean;
  projects?: () => Project[];
}

export function demoChat(options: DemoOptions = {}): Omit<Api, "snapshot" | "backupStatus" | "dataVersion"> {
  const projects = options.projects ?? (() => demo.projects);
  const initialChange = demoHistory[1]!;
  const created = Date.now() - 3600000;
  const conversations = new Map<string, Conversation>([[starterId, {
    id: starterId,
    title: "Yapay Zekâ başvurusu",
    created,
    updated: created,
    project: "Yapay Zekâ",
    project_id: demo.projects.find(item => item.name === "Yapay Zekâ")!.id,
    messages: [
      message("user", "Referans tarihini bulup ekler misin?", "Yapay Zekâ"),
      {
        ...message("assistant", fragments.join("")),
        backend: "claude",
        steps: [{ at: 0, tool: "save_deadline", state: "finished" }],
        change_ids: [initialChange.id],
      },
    ],
  }]]);
  const samples = [
    ["Yapay Zekâ", "Ders içerikleri", "Hangi dersleri eklemeliyim?", "Algoritmalar ve istatistikle başlayabilirsin."],
    [null, "Haftalık plan", "İlk hangi belgeyi hazırlayayım?", "Ortak özgeçmişi güncelleyebilirsin."],
    ["Veri Bilimi", "Ek süre", "Bölümden yanıt geldi mi?", "Henüz onay bekleniyor."],
    [null, "Çalışma takvimi", "Takvimi birlikte hazırlayalım.", ""],
  ] as const;
  samples.forEach(([project, title, question, text], index) => {
    const id = starterId.slice(0, -1) + (index + 2);
    const updated = created - (index + 1) * 86400000;
    const answer = message("assistant", text);
    if (!text) answer.questions = [{ title: "Ne zaman başlayalım?", options: ["Bugün", "Yarın"], multiple: false }];
    const project_id = demo.projects.find(item => item.name === project)?.id ?? null;
    conversations.set(id, { id, title, created: updated, updated, project, project_id, messages: [message("user", question, project), answer] });
  });
  const history = new Map(demoHistory.map(change => [change.id, { ...change }]));
  let nextChange = Math.max(...history.keys()) + 1;
  const keys = new Set<ApiBackend>();
  const files = new Map<string, { file: Attachment; preview?: Uint8Array<ArrayBuffer> }>();
  const referenced = (id: string) => [...conversations.values()].some(chat =>
    chat.messages.some(message => message.attachments?.some(file => file.id === id)));
  let active: { id: string; cancelled: boolean } | undefined;

  return {
    chatAttach: async frame => {
      const { header, data, pictures } = unpackAttachment(frame);
      const type = attachmentType(data);
      const sizeLimit = type.kind === "image" ? limits.imageBytes : type.kind === "text" ? limits.textBytes : limits.documentBytes;
      if (data.byteLength > sizeLimit) throw attachmentError("too_large");
      if (type.kind === "text") checkText(data);
      if (type.kind === "pdf") {
        const count = header.page_count ?? 0;
        if (!Number.isInteger(count) || count < 1 || count > limits.pdfPages || pictures.length > count) {
          throw attachmentError("too_many_pages");
        }
        for (const picture of pictures) {
          if (picture.byteLength > limits.pictureBytes) throw attachmentError("too_large");
          if (attachmentType(picture).media_type !== "image/jpeg") throw attachmentError("unsupported_type");
        }
      } else if (header.page_count != null || header.text != null || pictures.length) {
        throw attachmentError("invalid_frame");
      }
      const file: Attachment = {
        id: crypto.randomUUID(), name: attachmentName(header.name) || currentMessages().chatFiles.unnamed,
        ...type, size: data.byteLength, pages: header.page_count ?? null,
      };
      files.set(file.id, { file, preview: (type.kind === "image" ? data : pictures[0])?.slice() });
      return file;
    },
    chatAttachment: async id => {
      const entry = files.get(id);
      if (!entry) throw attachmentError("missing");
      if (!entry.preview) throw attachmentError("no_preview");
      return entry.preview.slice().buffer;
    },
    chatDiscard: async id => {
      if (referenced(id)) throw attachmentError("not_staged");
      files.delete(id);
    },
    chatModels: async () => structuredClone(models),
    chatModelChoices: async backend => backend === "claude"
      ? ["Fable", "Opus", "Sonnet", "Haiku"].map(name => ({ id: name.toLowerCase(), name }))
      : models.find(group => group.backend === "open_ai_api")!.choices.map(({ id }) => ({ id, name: id })),
    chatStatus: async backend => {
      if (backend === "codex" || backend === "claude") return { type: "ready", data: backend === "codex" ? "0.180.0" : "2.1.358" };
      return { type: keys.has(backend) ? "api_ready" : "no_key" };
    },
    chatSetKey: async (backend, key) => {
      if (!/^[!-~]+$/.test(key)) throw { code: "chat_failure", failure: "invalid_key" };
      keys.add(backend);
    },
    chatClearKey: async backend => { keys.delete(backend); },
    chatRename: async (id, title) => {
      if (active) throw { code: "chat_busy" };
      const chat = conversations.get(id);
      if (!chat) throw { code: "chat_not_found" };
      chat.title = title.trim();
    },
    chatList: async (query = "") => {
      const matches = matcher(query);
      return [
        ...[...conversations.values()]
          .filter(c => matches(c.title) || c.messages.some(m => matches(m.text)
            || m.questions.some(q => matches(q.title) || q.options.some(matches))
            || m.attachments?.some(file => matches(file.name))))
          .sort((a, b) => b.updated - a.updated)
          .map(({ id, title, created, updated, project, messages }) => ({ type: "summary" as const, id, title, created, updated,
            project, unanswered: !!messages.at(-1)?.questions.length })),
        ...(options.damaged && !query ? [{ type: "damaged" as const, id: null }] : []),
      ];
    },
    chatOpen: async id => {
      const conversation = conversations.get(id);
      if (!conversation) throw { code: "chat_not_found" };
      const project = projects().find(item => item.id === conversation.project_id);
      return structuredClone({ ...conversation, project: project?.name ?? conversation.project, project_id: project?.id ?? null });
    },
    chatDelete: async id => {
      if (active) throw { code: "chat_busy" };
      const attachments = conversations.get(id)?.messages.flatMap(message => message.attachments ?? []) ?? [];
      if (!conversations.delete(id)) throw { code: "chat_not_found" };
      for (const file of attachments) if (!referenced(file.id)) files.delete(file.id);
      return { remaining_programs: options.remaining ?? [], remaining_files: false };
    },
    chatSend: async (request, onEvent) => {
      if (active) throw { code: "chat_busy" };
      const prior = request.id ? conversations.get(request.id) : undefined;
      if (request.id && !prior) throw { code: "chat_not_found" };
      const ids = request.attachments ?? [];
      if (ids.length > limits.files) throw attachmentError("too_many_files");
      const attachments = [...new Set(ids)].map(id => {
        const entry = files.get(id);
        if (!entry) throw attachmentError("missing");
        return entry.file;
      });
      if (attachments.reduce((sum, file) => sum + file.size, 0) > limits.messageBytes) throw attachmentError("too_large");
      if (attachments.reduce((sum, file) => sum + (file.pages ?? 0), 0) > limits.messagePages) throw attachmentError("too_many_pages");
      if (!attachments.length && !request.text.trim()) throw attachmentError("empty_message");
      const choice = request.project;
      const id = choice?.type === "project" ? choice.id : choice?.type === "general" ? null : prior?.project_id ?? null;
      const selected = projects().find(item => item.id === id);
      if (choice?.type === "project" && !selected) throw { code: "chat_storage" };
      const now = Date.now();
      const conversation: Conversation = prior ?? {
        id: crypto.randomUUID(),
        title: request.text.trim().slice(0, 64) || attachments[0]!.name,
        created: now,
        updated: now,
        project: null,
        project_id: null,
        messages: [],
      };
      const turn = { id: conversation.id, cancelled: false };
      active = turn;
      const group = models.find(({ backend }) => backend === request.backend);
      const answer: ChatMessage = {
        ...message("assistant", ""),
        backend: request.backend,
        model: group ? request.model || group.default : request.model || null,
        error: "interrupted",
      };
      const continuing = conversation.messages.at(-1)?.questions.length;
      const project = choice?.type === "general" ? null : selected?.name ?? conversation.project;
      const user = message("user", request.text, project);
      user.project_changed = !!conversation.messages.length && conversation.project_id !== id;
      conversation.project = project;
      conversation.project_id = id;
      if (attachments.length) user.attachments = attachments;
      conversation.messages.push(user, answer);
      conversation.updated = now;
      conversations.set(conversation.id, conversation);
      const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
      const emit: typeof onEvent = event => {
        try { onEvent(event); } catch { /* The saved turn can be reopened. */ }
      };
      const finish = () => {
        answer.error = turn.cancelled ? "cancelled" : null;
        conversation.updated = Date.now();
        emit(turn.cancelled ? { type: "failed", data: "cancelled" } : { type: "done" });
        return structuredClone(conversation);
      };
      try {
        emit({ type: "started", data: turn.id });
        const write = async (parts: string[], note = false) => {
          if (turn.cancelled) return;
          const from = answer.text.length;
          const index = answer.notes.length;
          const mark = (to: number | null) => {
            answer.notes[index] = { from, to };
            emit({ type: "note", data: [index, { from, to }] });
          };
          if (note) mark(null);
          for (const part of parts) {
            if (turn.cancelled) break;
            answer.text += part;
            emit({ type: "text", data: part });
            await wait(150);
          }
          if (note) mark(answer.text.length);
        };
        await wait(600);
        if (!turn.cancelled && (continuing || /plan|öncelik|priorit/i.test(request.text))) {
          if (continuing) {
            const month = request.text.includes("Nisan") ? "Nisan" : "Mart";
            const first = request.text.includes("Referans") ? "referans mektubunu istemek" : "belgeleri gözden geçirmek";
            await write([month + " takviminde ilk adım, " + first + "."]);
          } else {
            answer.questions = [
              { title: "Tarih", options: ["Mart 2027", "Nisan 2027"], multiple: false },
              { title: "Belgeler", options: ["Referans", "Özgeçmiş", "Portfolyo"], multiple: true },
            ];
            emit({ type: "questions", data: answer.questions });
          }
          return finish();
        }
        await write(["**Referans** tarihini ", "kontrol ediyorum."], true);
        for (const tool of ["get_project", "save_deadline"]) {
          if (turn.cancelled) break;
          const index = answer.steps.length;
          const step = { at: answer.text.length, tool, state: "running" as const };
          answer.steps.push(step);
          emit({ type: "step_started", data: [index, step] });
          await wait(550);
          const finished = { ...step, state: turn.cancelled ? "failed" as const : "finished" as const };
          answer.steps[index] = finished;
          emit({ type: "step_finished", data: [index, finished] });
          if (!turn.cancelled && tool === "save_deadline") {
            const change = { ...initialChange, id: nextChange++, at: new Date().toISOString() };
            history.set(change.id, change);
            answer.change_ids.push(change.id);
          }
        }
        await write(["Tarihi buldum. ", "Özeti hazırlıyorum."], true);
        if (!turn.cancelled) await wait(1200);
        await write(["## Başvuru takvimi\n\n", "- **Referans** tarihini kaydettim.\n", "- ", fragments[1]!,
          "\n\n| Belge | Son tarih |\n|---|---|\n", "| Referans | 15 Ocak 2027 |"]);
        if (!turn.cancelled && options.correctedText !== undefined) {
          answer.text = options.correctedText;
          answer.notes = [];
          answer.steps = answer.steps.map(step => ({ ...step, at: 0 }));
          emit({ type: "text_replaced", data: [answer.text, answer.steps, []] });
        }
        return finish();
      } finally {
        active = undefined;
      }
    },
    chatStatusTurn: async () => active ? { type: "running", id: active.id } : { type: "idle" },
    chatCancel: async () => { if (active) active.cancelled = true; },
    history: async (limit, before) => structuredClone([...history.values()]
      .filter(change => before == null || change.id < before)
      .sort((a, b) => b.id - a.id)
      .slice(0, limit)),
    changes: async ids => structuredClone(ids.flatMap(id => {
      const change = history.get(id);
      return change ? [change] : [];
    })),
    memorySkipCount: async () => 0,
    clearMemorySkips: async () => {},
    chatProposal: async () => { throw { code: "chat_not_found" }; },
    memories: async () => [],
    apply: async action => {
      if (action.type !== "undo_change") {
        throw { code: "invalid", message: "Tarayıcı demosu salt okunur." };
      }
      const change: Change | undefined = history.get(action.id);
      if (!change) throw { code: "not_found" };
      if (!change.can_undo) throw { code: "changed_since" };
      history.set(change.id, { ...change, can_undo: false, undone: true });
      return null;
    },
    restoreBackup: async () => {
      if (active || !options.allowRestore) throw { code: active ? "chat_busy" : "backup" };
      history.clear();
      for (const conversation of conversations.values()) {
        for (const item of conversation.messages) item.change_ids = [];
      }
    },
  };
}
