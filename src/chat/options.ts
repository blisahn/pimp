import { createContext, useEffect, useRef, useState } from "react";
import type { ApiBackend, ApiModels, ChatBackend, ChatError, ChatFailure, ChatStatus } from "@/lib/chat";
import { useSettings } from "@/lib/settings";
import { reportError, useApp } from "@/lib/state";
import { names } from "./words";

export const ChatRunning = createContext(false);
export const backends = Object.keys(names) as ChatBackend[];
export type Probe = ChatStatus | { type: "error"; failure: ChatFailure };
export type Section = "appearance" | "language" | "chat" | "keys" | "backups";
export const ready = (probe?: Probe) => probe?.type === "ready" || probe?.type === "api_ready";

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
  function model(b: ApiBackend) {
    if (!catalog) return settings[b];
    const group = catalog.find(g => g.backend === b);
    return group?.choices.find(c => c.id === settings[b])?.id ?? group?.default;
  }
  return { running, setRunning, dialog, setDialog, section, setSection, configure, catalog, status, saving, saved, changeKey, backend, model };
}
export type Options = ReturnType<typeof useChatOptions>;
