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
  return { role, text, context, backend: null, model: null, error: null, steps: [], notices: [], change_ids: [] };
}

interface DemoOptions {
  damaged?: boolean;
  remaining?: InstalledBackend[];
  correctedText?: string;
  allowRestore?: boolean;
}

export function demoChat(options: DemoOptions = {}): Omit<Api, "snapshot" | "backupStatus" | "dataVersion"> {
  const initialChange = demoHistory[1]!;
  const created = Date.parse(initialChange.at);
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
        steps: [{ tool: "save_deadline", state: "finished" }],
        change_ids: [initialChange.id],
      },
    ],
  }]]);
  const history = new Map(demoHistory.map(change => [change.id, { ...change }]));
  let nextChange = Math.max(...history.keys()) + 1;
  const keys = new Set<ApiBackend>();
  let active: { id: string; cancelled: boolean } | undefined;

  return {
    chatModels: async () => structuredClone(models),
    chatStatus: async backend => {
      if (backend === "codex" || backend === "claude") return { type: "ready", data: backend === "codex" ? "0.180.0" : "2.1.358" };
      return { type: keys.has(backend) ? "api_ready" : "no_key" };
    },
    chatSetKey: async (backend, key) => {
      if (!/^[!-~]+$/.test(key)) throw { code: "chat_failure", failure: "invalid_key" };
      keys.add(backend);
    },
    chatClearKey: async backend => { keys.delete(backend); },
    chatList: async () => [
      ...[...conversations.values()]
        .sort((a, b) => b.updated - a.updated)
        .map(({ id, title, created, updated }) => ({ type: "summary" as const, id, title, created, updated })),
      ...(options.damaged ? [{ type: "damaged" as const, id: null }] : []),
    ],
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
        model: group ? request.model || group.default : null,
        error: "interrupted",
      };
      conversation.messages.push(message("user", request.text, request.context ?? null), answer);
      conversations.set(conversation.id, conversation);
      const wait = () => new Promise<void>(resolve => setTimeout(resolve, 80));
      const emit: typeof onEvent = event => {
        try { onEvent(event); } catch { /* The saved turn can be reopened. */ }
      };
      try {
        emit({ type: "started", data: turn.id });
        const step = { tool: "save_deadline", state: "running" as const };
        answer.steps.push(step);
        emit({ type: "step_started", data: [0, step] });
        await wait();
        if (turn.cancelled) {
          answer.steps[0] = { ...step, state: "failed" };
        } else {
          answer.steps[0] = { ...step, state: "finished" };
          const change = { ...initialChange, id: nextChange++, at: new Date().toISOString() };
          history.set(change.id, change);
          answer.change_ids.push(change.id);
        }
        emit({ type: "step_finished", data: [0, answer.steps[0]!] });
        for (const fragment of fragments) {
          if (turn.cancelled) break;
          answer.text += fragment;
          emit({ type: "text", data: fragment });
          await wait();
        }
        if (!turn.cancelled && options.correctedText !== undefined) {
          answer.text = options.correctedText;
          emit({ type: "text_replaced", data: answer.text });
        }
        answer.error = turn.cancelled ? "cancelled" : null;
        conversation.updated = Date.now();
        emit(turn.cancelled ? { type: "failed", data: "cancelled" } : { type: "done" });
        return structuredClone(conversation);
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
