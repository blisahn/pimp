import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ApiBackend, ApiModels, ChatBackend, ChatError, ChatFailure, ChatStatus, InstalledBackend, ModelChoice } from "@/lib/chat";
import { useSettings } from "@/lib/settings";
import { reportError, useApp } from "@/lib/state";
import { names } from "./words";

export const ChatActivity = createContext<Pick<Options, "running" | "undoing" | "beginUndo"> | null>(null);
export const backends = Object.keys(names) as ChatBackend[];
export type Probe = ChatStatus | { type: "error"; failure: ChatFailure };
export type Section = "appearance" | "language" | "chat" | "memory" | "keys" | "backups";
export const ready = (probe?: Probe) => probe?.type === "ready" || probe?.type === "api_ready";
export const installed = (b: ChatBackend): b is InstalledBackend => b === "codex" || b === "claude";
const READY_MAX_AGE = 5 * 60_000;

export function useChatUndo() {
  const activity = useContext(ChatActivity)!;
  const pending = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => pending.current?.abort(), []);
  return {
    blocked: activity.running || activity.undoing,
    async run(undo: (signal: AbortSignal) => Promise<void>) {
      const release = activity.beginUndo();
      if (!release) return;
      const controller = new AbortController();
      pending.current = controller;
      controller.signal.addEventListener("abort", release, { once: true });
      try {
        await undo(controller.signal);
      } finally {
        controller.abort();
        pending.current = null;
      }
    },
  };
}

export function failureOf(error: unknown): ChatFailure {
  const e = error as ChatError | null;
  if (e?.code === "chat_failure") return e.failure;
  return e?.code === "chat_worker" ? "interrupted" : "storage";
}

export function useChatOptions(page = false) {
  const { client } = useApp();
  const { settings } = useSettings();
  const [dialog, setDialog] = useState(false);
  const [section, setSection] = useState<Section>("appearance");
  const [running, showRunning] = useState(false);
  const [undoing, showUndoing] = useState(false);
  const activity = useRef<{ turn: boolean; undo?: object }>({ turn: false });
  function setRunning(value: boolean) {
    activity.current.turn = value;
    showRunning(value);
  }
  function beginTurn() {
    if (activity.current.turn || activity.current.undo) return false;
    setRunning(true);
    return true;
  }
  function beginUndo() {
    if (activity.current.turn || activity.current.undo) return;
    const token = {};
    activity.current.undo = token;
    showUndoing(true);
    return () => {
      if (activity.current.undo !== token) return;
      delete activity.current.undo;
      showUndoing(false);
    };
  }
  const [catalog, setCatalog] = useState<ApiModels[]>();
  const [status, setStatus] = useState<Partial<Record<ChatBackend, Probe>>>({});
  const [saving, setSaving] = useState<Partial<Record<ChatBackend, boolean>>>({});
  const [saved, setSaved] = useState<Partial<Record<ApiBackend, boolean>>>({});
  const checks = useRef(new Map<ChatBackend, number>());
  const readyAt = useRef(new Map<ChatBackend, number>());
  // Read once while the app runs. A refused model reads the list again.
  const [offered, setOffered] = useState<Partial<Record<InstalledBackend, ModelChoice[]>>>({});
  const asked = useRef(new Set<InstalledBackend>());
  const choiceRequests = useRef(new Map<InstalledBackend, number>());

  function loadChoices(b: InstalledBackend) {
    if (asked.current.has(b)) return;
    asked.current.add(b);
    const n = (choiceRequests.current.get(b) ?? 0) + 1;
    choiceRequests.current.set(b, n);
    // Without a list the stored choice is still sent, and the next check tries again.
    client.chatModelChoices(b).then(list => {
      if (choiceRequests.current.get(b) === n) setOffered(prev => ({ ...prev, [b]: list }));
    }, () => {
      if (choiceRequests.current.get(b) === n) asked.current.delete(b);
    });
  }

  function reloadChoices(b: InstalledBackend) {
    asked.current.delete(b);
    loadChoices(b);
  }

  async function check(b: ChatBackend) {
    const n = (checks.current.get(b) ?? 0) + 1;
    checks.current.set(b, n);
    readyAt.current.delete(b);
    setStatus(prev => ({ ...prev, [b]: undefined }));
    const result: Probe = await client.chatStatus(b).catch(error =>
      ({ type: "error" as const, failure: failureOf(error) }));
    if (checks.current.get(b) !== n) return;
    if (ready(result)) readyAt.current.set(b, Date.now());
    setStatus(prev => ({ ...prev, [b]: result }));
    if (b !== "codex" && b !== "claude" && (result.type !== "error" || result.failure === "provider_unreachable")) {
      setSaved(prev => ({ ...prev, [b]: result.type !== "no_key" }));
    }
  }

  function staleAfterFailure(b: ChatBackend, failure: ChatFailure | null | undefined) {
    if (failure === "not_signed_in" || failure === "missing" || failure === "too_old" || failure === "key_rejected") {
      readyAt.current.delete(b);
      checks.current.set(b, (checks.current.get(b) ?? 0) + 1);
    }
  }

  async function changeKey(b: ApiBackend, operation: Promise<void>, storing: boolean) {
    setSaving(prev => ({ ...prev, [b]: true }));
    try {
      await operation;
      setSaved(prev => ({ ...prev, [b]: storing }));
      await check(b);
    } catch (error) {
      readyAt.current.delete(b);
      setStatus(prev => ({ ...prev, [b]: { type: "error", failure: failureOf(error) } }));
    } finally {
      setSaving(prev => ({ ...prev, [b]: false }));
    }
  }

  // Opens Settings where the given assistant can be set up.
  function configure(b?: ChatBackend) {
    setSection(b && b !== "codex" && b !== "claude" ? "keys" : "chat");
    setDialog(true);
  }

  const visible = page || !!settings.chatOpen;
  const wasOpen = useRef({ dialog: false, chat: false });
  useEffect(() => {
    const settingsOpened = dialog && !wasOpen.current.dialog;
    if (settingsOpened || (visible && !wasOpen.current.chat)) {
      for (const b of backends) {
        const at = readyAt.current.get(b);
        if (settingsOpened || at === undefined || Date.now() - at >= READY_MAX_AGE) void check(b);
      }
      client.chatModels().then(setCatalog, reportError);
    }
    wasOpen.current = { dialog, chat: visible };
  }, [dialog, visible, client]);

  const backend = settings.backend ?? (ready(status.codex) ? "codex"
    : status.codex && ready(status.claude) ? "claude" : undefined);
  useEffect(() => {
    if (visible && backend && installed(backend) && ready(status[backend])) loadChoices(backend);
  }, [visible, backend, status]);

  /** Undefined or empty until the list of models is known. */
  function choices(b: ChatBackend): ModelChoice[] | undefined {
    return installed(b) ? offered[b]
      : catalog?.find(g => g.backend === b)?.choices.map(c => ({ id: c.id, name: c.id }));
  }
  /** The stored model is no longer offered. */
  function gone(b: ChatBackend) {
    const list = choices(b);
    return !!settings[b] && !!list?.length && !list.some(c => c.id === settings[b]);
  }
  /** What to send. An API needs a model, an installed program has its own default. */
  function model(b: ChatBackend) {
    const stored = gone(b) ? undefined : settings[b];
    if (installed(b) || !catalog) return stored;
    return stored ?? catalog.find(g => g.backend === b)?.default;
  }
  return { running, setRunning, undoing, beginTurn, beginUndo, dialog, setDialog, section, setSection, configure,
    catalog, status, saving, saved, changeKey, backend, choices, gone, model, reloadChoices, staleAfterFailure };
}
export type Options = ReturnType<typeof useChatOptions>;
