import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ChatError, ChatEvent, ChatMessage, Conversation } from "@/lib/chat";
import { useApp, reportError } from "@/lib/state";
import { failureOf, type Options } from "./options";
import { failures, sendFailures } from "./words";

function message(role: ChatMessage["role"], text: string): ChatMessage {
  return { role, text, context: null, backend: null, model: null, steps: [], notes: [], questions: [], notices: [], error: null, change_ids: [] };
}

function receive(reply: ChatMessage, event: ChatEvent): ChatMessage {
  switch (event.type) {
    case "text": return { ...reply, text: reply.text + event.data };
    case "text_replaced": {
      const [text, steps, notes] = event.data;
      return { ...reply, text, steps, notes };
    }
    case "questions": return { ...reply, questions: event.data };
    case "note": {
      const notes = reply.notes.slice();
      notes[event.data[0]] = event.data[1];
      return { ...reply, notes };
    }
    case "step_started":
    case "step_finished": {
      const steps = reply.steps.slice();
      steps[event.data[0]] = event.data[1];
      return { ...reply, steps };
    }
    case "notice": return { ...reply, notices: [...reply.notices, event.data] };
    case "failed": return { ...reply, error: event.data };
    default: return reply;
  }
}

export function useConversation(options: Options, visible: boolean, signal: (value: "running" | "new" | null) => void) {
  const { client, restoreRevision, restoring, chatWrites } = useApp();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [partial, setPartial] = useState<ChatMessage>();
  const { running, setRunning } = options;
  const [loading, setLoading] = useState(true);
  const [announcement, announce] = useState("");
  const [sendError, setSendError] = useState<[string, string]>();
  const [id, setId] = useState<string>();
  const [revision, setRevision] = useState(restoreRevision);
  const current = useRef(id);
  const shown = useRef(visible);
  const live = useRef(false);
  useLayoutEffect(() => {
    shown.current = visible;
    current.current = id;
    chatWrites.current.pending = visible && running;
    if (visible) signal(null);
    else if (running) signal("running");
  }, [visible, running, id, signal, chatWrites]);

  function finish(result?: Conversation) {
    setPartial(undefined);
    const last = result?.messages.at(-1);
    if (result) {
      setId(result.id);
      setMessages(result.messages);
    }
    if (shown.current) {
      for (const change of last?.change_ids ?? []) chatWrites.current.ids.add(change);
      announce(last ? [last.text, ...last.questions.map(q => q.title)].join("\n") : "");
    } else signal("new");
    chatWrites.current.pending = false;
    setRunning(false);
  }

  useEffect(() => {
    let disposed = false;
    let timer: number;
    let activeId = current.current;
    let recovering = false;
    async function resume() {
      try {
        const status = await client.chatStatusTurn();
        if (disposed) return;
        if (status.type === "running") {
          recovering = true;
          activeId = status.id ?? activeId;
          setRunning(true);
          setId(activeId);
          timer = window.setTimeout(resume, activeId ? 500 : 50);
          return;
        }
        const conversation = activeId ? await client.chatOpen(activeId) : undefined;
        if (disposed) return;
        if (recovering) finish(conversation);
        else setMessages(conversation?.messages ?? []);
      } catch (error) {
        if (disposed) return;
        reportError(error);
        setId(undefined);
        setMessages([]);
        setRunning(false);
      }
      setRevision(restoreRevision);
      setLoading(false);
    }
    setLoading(true);
    setMessages([]);
    void resume();
    return () => { disposed = true; clearTimeout(timer); };
  }, [client, restoreRevision]);

  async function select(next?: string) {
    if (running || loading || restoring) return;
    setLoading(true);
    setSendError(undefined);
    const request = ++selection.current;
    try {
      const data = next ? await client.chatOpen(next) : undefined;
      if (request !== selection.current) return;
      setMessages(data?.messages ?? []);
      setId(next);
      announce("");
    } catch (error) {
      reportError(error);
    } finally {
      if (request === selection.current) setLoading(false);
    }
  }
  const selection = useRef(0);
  useLayoutEffect(() => { selection.current++; }, [restoreRevision]);

  async function send(text: string, context: string | null, restoreDraft: () => void) {
    const { backend } = options;
    if (!backend || !text.trim() || live.current || running || loading || restoring) return;
    live.current = true;
    chatWrites.current.pending = shown.current;
    setRunning(true);
    announce("");
    setSendError(undefined);
    const model = backend === "codex" || backend === "claude" ? null : options.model(backend) ?? null;
    const prior = [...messages, { ...message("user", text), context }];
    let accepting = true;
    let started = false;
    let reply: ChatMessage = { ...message("assistant", ""), backend, model };
    setMessages(prior);
    setPartial(reply);
    try {
      const conversation = await client.chatSend({ id, text, context, backend, model }, event => {
        if (!accepting) return;
        if (event.type === "started") {
          started = true;
          setId(event.data);
        } else {
          reply = receive(reply, event);
          setPartial(reply);
        }
      });
      finish(conversation);
    } catch (error) {
      if (started) {
        reply = { ...reply, error: failureOf(error) };
        setMessages([...prior, reply]);
      } else {
        const code = (error as ChatError | null)?.code;
        setSendError((code && sendFailures[code]) || failures[failureOf(error)]);
        setMessages(messages);
        restoreDraft();
      }
      finish();
    } finally {
      accepting = false;
      live.current = false;
    }
  }
  return { id, partial, messages: !loading && revision === restoreRevision ? messages : [], loading, running, select, send, announcement, sendError };
}
