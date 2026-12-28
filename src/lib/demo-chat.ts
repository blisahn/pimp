import { matcher } from "./text";
import catalog from "../../chat/model-catalog.json";
import type { Api } from "./api";
import type { ApiBackend, ApiModels, ChatMessage, Conversation, InstalledBackend } from "./chat";
import { demoHistory } from "./demo";
import type { Change } from "./model";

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
}

export function demoChat(options: DemoOptions = {}): Omit<Api, "snapshot" | "backupStatus" | "dataVersion"> {
  const initialChange = demoHistory[1]!;
  const created = Date.now() - 3600000;
  const conversations = new Map<string, Conversation>([[starterId, {
    id: starterId,
    title: "Yapay Zekâ başvurusu",
    created,
    updated: created,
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
    conversations.set(id, { id, title, created: updated, updated, messages: [message("user", question, project), answer] });
  });
  const history = new Map(demoHistory.map(change => [change.id, { ...change }]));
  let nextChange = Math.max(...history.keys()) + 1;
  const keys = new Set<ApiBackend>();
  let active: { id: string; cancelled: boolean } | undefined;

  return {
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
            || m.questions.some(q => matches(q.title) || q.options.some(matches))))
          .sort((a, b) => b.updated - a.updated)
          .map(({ id, title, created, updated, messages }) => ({ type: "summary" as const, id, title, created, updated,
            project: messages[0]?.context ?? null, unanswered: !!messages.at(-1)?.questions.length })),
        ...(options.damaged && !query ? [{ type: "damaged" as const, id: null }] : []),
      ];
    },
    chatOpen: async id => {
      const conversation = conversations.get(id);
      if (!conversation) throw { code: "chat_not_found" };
      return structuredClone(conversation);
    },
    chatDelete: async id => {
      if (active) throw { code: "chat_busy" };
      if (!conversations.delete(id)) throw { code: "chat_not_found" };
      return { remaining_programs: options.remaining ?? [] };
    },
    chatSend: async (request, onEvent) => {
      if (active) throw { code: "chat_busy" };
      const prior = request.id ? conversations.get(request.id) : undefined;
      if (request.id && !prior) throw { code: "chat_not_found" };
      const now = Date.now();
      const conversation: Conversation = prior ?? {
        id: crypto.randomUUID(),
        title: request.text.trim().slice(0, 64),
        created: now,
        updated: now,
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
      conversation.messages.push(message("user", request.text, request.context ?? null), answer);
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
