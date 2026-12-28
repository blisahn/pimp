import { createContext, useEffect, useRef, useState } from "react";
import type { ApiBackend, ApiModels, ChatBackend, ChatError, ChatFailure, ChatStatus, InstalledBackend, ModelChoice } from "@/lib/chat";
import { useSettings } from "@/lib/settings";
import { reportError, useApp } from "@/lib/state";
import { names } from "./words";

export const ChatRunning = createContext(false);
export const backends = Object.keys(names) as ChatBackend[];
export type Probe = ChatStatus | { type: "error"; failure: ChatFailure };
export type Section = "appearance" | "language" | "chat" | "keys" | "backups";
export const ready = (probe?: Probe) => probe?.type === "ready" || probe?.type === "api_ready";
export const installed = (b: ChatBackend): b is InstalledBackend => b === "codex" || b === "claude";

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
  const [running, setRunning] = useState(false);
  const [catalog, setCatalog] = useState<ApiModels[]>();
  const [status, setStatus] = useState<Partial<Record<ChatBackend, Probe>>>({});
  const [saving, setSaving] = useState<Partial<Record<ChatBackend, boolean>>>({});
  const [saved, setSaved] = useState<Partial<Record<ApiBackend, boolean>>>({});
  const checks = useRef(new Map<ChatBackend, number>());
  // Read once while the app runs. A refused model reads the list again.
  const [offered, setOffered] = useState<Partial<Record<InstalledBackend, ModelChoice[]>>>({});
  const asked = useRef(new Set<InstalledBackend>());

  function loadChoices(b: InstalledBackend) {
    if (asked.current.has(b)) return;
    asked.current.add(b);
    // Without a list the stored choice is still sent, and the next check tries again.
    client.chatModelChoices(b).then(list => setOffered(prev => ({ ...prev, [b]: list })),
      () => asked.current.delete(b));
  }

  function reloadChoices(b: InstalledBackend) {
    asked.current.delete(b);
    loadChoices(b);
  }

  async function check(b: ChatBackend) {
    const n = (checks.current.get(b) ?? 0) + 1;
    checks.current.set(b, n);
    setStatus(prev => ({ ...prev, [b]: undefined }));
    const result: Probe = await client.chatStatus(b).catch(error =>
      ({ type: "error" as const, failure: failureOf(error) }));
    if (checks.current.get(b) !== n) return;
    setStatus(prev => ({ ...prev, [b]: result }));
    if (b !== "codex" && b !== "claude" && (result.type !== "error" || result.failure === "provider_unreachable")) {
      setSaved(prev => ({ ...prev, [b]: result.type !== "no_key" }));
    }
  }

  async function changeKey(b: ApiBackend, operation: Promise<void>, storing: boolean) {
    setSaving(prev => ({ ...prev, [b]: true }));
    try {
      await operation;
      setSaved(prev => ({ ...prev, [b]: storing }));
      await check(b);
    } catch (error) {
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
    if ((dialog && !wasOpen.current.dialog) || (visible && !wasOpen.current.chat)) {
      backends.forEach(check);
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
  return { running, setRunning, dialog, setDialog, section, setSection, configure, catalog, status, saving, saved, changeKey, backend, choices, gone, model, reloadChoices };
}
export type Options = ReturnType<typeof useChatOptions>;
