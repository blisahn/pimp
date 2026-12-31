import type { Project } from "@/lib/model";
import type { Answers } from "./Questions";
import { chatTransition } from "./transition";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Attachment, ChatError, ChatEvent, ChatMessage, ChatProjectChoice, Conversation, MemoryProposal } from "@/lib/chat";
import { useApp, reportError } from "@/lib/state";
import { failureOf, installed, type Options } from "./options";
import { failures, sendFailures } from "./words";
import { useAttachmentDrafts, draftLimit, type DraftFile } from "./useAttachmentDrafts";
import { attachmentReason } from "@/lib/attachmentFrame";
import { tr } from "@/lib/i18n/tr";
import { en } from "@/lib/i18n/en";

export type SendSource = "draft" | "card" | "retry" | "retry-refusal";
type Draft = { text: string; restored?: string };

function hasRestoredText(text: string, restored: string) {
  return text === restored || text.startsWith(restored + "\n");
}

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

type ProjectContext = Pick<Conversation, "project" | "project_id">;
type OpenConversation = ProjectContext & Pick<Conversation, "messages">;
const general: ProjectContext = { project: null, project_id: null };

export function useConversation(options: Options, visible: boolean, page: boolean, newProject: Project | null) {
  const { client, snapshot, restoreRevision, restoring, chatWrites } = useApp();
  const files = useAttachmentDrafts(client);
  const [draft, showDraft] = useState("");
  const drafts = useRef(new Map<string | undefined, Draft>());
  const [choices, setChoices] = useState(new Map<string | undefined, Project | null>());
  const answers = useRef(new Map<string, { index: number; values: Answers }>());
  const [readError, setReadError] = useState<"missing" | "failed">();
  const [attempt, retry] = useState(0);
  const [thread, setThread] = useState(0);
  const [freshFrom, setFreshFrom] = useState<number>();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [savedProject, setProject] = useState(general);
  const [partial, setPartial] = useState<ChatMessage>();
  const { running, setRunning } = options;
  const [loading, setLoading] = useState(true);
  const [announcement, announce] = useState("");
  const [sendError, setSendError] = useState<[string, string]>();
  const [id, setId] = useState<string>();
  const [activeId, setActiveId] = useState<string>();
  const [unread, setUnread] = useState(new Set<string>());
  const [revision, setRevision] = useState(restoreRevision);
  const current = useRef(id);
  const shown = useRef(visible);
  const selection = useRef(0);
  // One in-flight turn owns the streaming reply even while another chat is open.
  const prior = useRef<OpenConversation | null>(null);
  const recovery = useRef<{ turn?: string } | null>(null);
  const following = running && (!activeId || id === activeId);
  const choice = choices.get(id);
  const selectedProject = choice !== undefined ? choice : id ? null : newProject;
  const effectiveProject = selectedProject ? { project: selectedProject.name, project_id: selectedProject.id }
    : choice === null || !id ? general : savedProject;

  function saveChoice(owner: string | undefined, project: Project | null | undefined) {
    setChoices(previous => {
      const next = new Map(previous);
      if (project === undefined) next.delete(owner);
      else next.set(owner, project);
      return next;
    });
  }

  function displayConversation(data?: OpenConversation | null) {
    setMessages(data?.messages ?? []);
    setProject({ project: data?.project ?? null, project_id: data?.project_id ?? null });
  }

  function saveDraft(owner: string | undefined, value: Draft) {
    if (value.text) drafts.current.set(owner, value);
    else drafts.current.delete(owner);
    if (current.current === owner) showDraft(value.text);
  }

  function setDraft(text: string) {
    const restored = drafts.current.get(current.current)?.restored;
    saveDraft(current.current, { text, restored: restored && hasRestoredText(text, restored) ? restored : undefined });
  }
  useLayoutEffect(() => {
    shown.current = visible && !loading;
    chatWrites.current.pending = shown.current && following;
    if (visible && id && !loading && unread.has(id)) {
      setUnread(prev => { const next = new Set(prev); next.delete(id); return next; });
    }
  }, [visible, following, id, chatWrites, unread, loading]);

  function choose(next?: string) {
    current.current = next;
    setId(next);
  }

  function finish(turn: string | undefined, result?: Conversation) {
    const last = result?.messages.at(-1);
    if (last?.backend) options.staleAfterFailure(last.backend, last.error);
    const selected = current.current === turn;
    if (selected && result) {
      choose(result.id);
      displayConversation(result);
    }
    if (shown.current && selected) {
      for (const change of last?.change_ids ?? []) chatWrites.current.ids.add(change);
      announce(last ? [last.text, last.proposal?.saved?.text ?? last.proposal?.fields.text, ...last.questions.map(q => q.title)].filter(Boolean).join("\n") : "");
    } else if (result) setUnread(prev => new Set(prev).add(result.id));
    chatWrites.current.pending = false;
    // A switch back to this turn may still be waiting for the transition snapshot.
    if (prior.current && result) Object.assign(prior.current, result);
    prior.current = null;
    setPartial(undefined);
    setActiveId(undefined);
    recovery.current = null;
    setRunning(false);
  }

  useLayoutEffect(() => {
    selection.current++;
    // Pending IDs belong to the database where the projects were picked.
    setChoices(previous => new Map([...previous].filter(([, project]) => project === null)));
  }, [restoreRevision]);
  useEffect(() => {
    let disposed = false;
    let timer: number;
    const request = selection.current;
    let turn = recovery.current ? recovery.current.turn : current.current;
    let opened = false;
    let active = recovery.current !== null;
    async function resume() {
      try {
        const status = await client.chatStatusTurn();
        if (disposed) return;
        active = status.type === "running";
        if (status.type === "running") {
          if (!opened || !turn) {
            turn = status.id ?? undefined;
            setActiveId(turn);
            choose(turn);
            setRunning(true);
            recovery.current = { turn };
            opened = true;
            if (turn) {
              const data = await client.chatOpen(turn);
              if (disposed) return;
              prior.current = { ...data, messages: data.messages.slice(0, -1) };
              displayConversation(prior.current);
              setRevision(restoreRevision);
              setLoading(false);
            }
          }
          timer = window.setTimeout(resume, turn ? 500 : 50);
          return;
        }
        const conversation = turn ? await client.chatOpen(turn) : undefined;
        if (disposed) return;
        if (current.current === turn) setReadError(undefined);
        if (recovery.current) finish(turn, conversation);
        else displayConversation(conversation);
      } catch (error) {
        if (disposed) return;
        if (current.current === turn) {
          setReadError((error as ChatError | null)?.code === "chat_not_found" ? "missing" : "failed");
        } else reportError(error);
        // A failed snapshot read does not end an installed turn.
        if (active) timer = window.setTimeout(resume, 500);
        else finish(turn);
      }
      setRevision(restoreRevision);
      if (request === selection.current) setLoading(false);
    }
    setLoading(true);
    setReadError(undefined);
    setMessages([]);
    setFreshFrom(undefined);
    void resume();
    return () => { disposed = true; clearTimeout(timer); };
  }, [client, restoreRevision, attempt]);

  const canSelect = !restoring && !(running && !activeId);
  const select = useCallback(async (next?: string) => {
    if (!canSelect || (next && next === current.current)) return;
    const request = ++selection.current;
    setSendError(undefined);
    announce("");
    setLoading(true);
    try {
      const data = next && next === activeId ? prior.current : next ? await client.chatOpen(next) : undefined;
      if (request !== selection.current) return;
      function display() {
        if (request !== selection.current) return;
        setReadError(undefined);
        displayConversation(data);
        showDraft(drafts.current.get(next)?.text ?? "");
        setFreshFrom(undefined);
        setThread(request);
        choose(next);
        setLoading(false);
      }
      if (page) chatTransition("log", display);
      else display();
    } catch (error) {
      if (request === selection.current) {
        setLoading(false);
        reportError(error);
      }
    }
  }, [client, canSelect, activeId, page]);

  const deleted = useCallback((removed: string) => {
    drafts.current.delete(removed);
    saveChoice(removed, undefined);
    files.discardDraft(removed);
    answers.current.delete(removed);
    setUnread(prev => { const next = new Set(prev); next.delete(removed); return next; });
    if (current.current === removed) void select();
  }, [select, files]);

  function filesForSend(source?: SendSource, priorFiles: Attachment[] = []) {
    const ready = files.cards(current.current).flatMap(card => card.attachment ? [card.attachment] : []);
    if (source === "retry") return priorFiles;
    if (source === "card") return [];
    return ready;
  }

  function canRetryRefusal(priorFiles: Attachment[] = []) {
    const cards = files.cards(current.current);
    return cards.length === priorFiles.length
      && priorFiles.every(file => cards.some(card => card.attachment?.id === file.id));
  }

  async function send(text: string, source?: SendSource, priorFiles?: Attachment[]) {
    const { backend } = options;
    const cards = files.cards(current.current);
    const attachments = filesForSend(source, priorFiles);
    if (readError || !backend || (!text.trim() && !attachments.length) || prior.current || running || loading || restoring
      || cards.some(card => !card.attachment) || draftLimit(cards)
      || (source === "retry-refusal" && !canRetryRefusal(priorFiles)) || !options.beginTurn()) return;
    chatWrites.current.pending = shown.current;
    announce("");
    setSendError(undefined);
    const model = options.model(backend) ?? null;
    const { project, project_id } = effectiveProject;
    const name = snapshot.projects.find(item => item.id === project_id)?.name ?? project;
    const history = [...messages, {
      ...message("user", text), context: name, attachments,
      project_changed: !!messages.length && (project_id !== savedProject.project_id || project !== savedProject.project),
    }];
    prior.current = { messages: history, project: name, project_id };
    const requestedProject: ChatProjectChoice | undefined = choice === undefined && (id || newProject === null)
      ? undefined : selectedProject ? { type: "project", id: selectedProject.id } : { type: "general" };
    let accepting = true;
    let started = false;
    let turn = id;
    if (attachments.length) files.consume(turn, attachments);
    const before = drafts.current.get(id);
    const retryRestored = source === "retry-refusal" && before?.restored === text;
    if (retryRestored) {
      saveDraft(id, { text: before.text.slice(text.length + 1) });
    } else if (source === "draft" || (source !== "retry-refusal" && before?.text === text)) {
      saveDraft(id, { text: "" });
    }
    function moveDraft(next: string) {
      if (next === turn) return;
      const kept = drafts.current.get(turn);
      drafts.current.delete(turn);
      if (kept) drafts.current.set(next, kept);
      files.move(turn, next);
      turn = next;
    }
    function restoreDraft() {
      if (source === "retry-refusal" && !retryRestored) return;
      const kept = drafts.current.get(turn)?.text;
      saveDraft(turn, { text: kept ? text + "\n" + kept : text, restored: text });
    }
    // An installed program says which model answers; the choice may be an alias.
    let reply: ChatMessage = { ...message("assistant", ""), backend, model: installed(backend) ? null : model };
    setFreshFrom(messages.length);
    setMessages(history);
    setPartial(reply);
    try {
      const request = { id, text, backend, model,
        ...(requestedProject ? { project: requestedProject } : {}),
        ...(attachments.length ? { attachments: attachments.map(file => file.id) } : {}),
      };
      const conversation = await client.chatSend(request, event => {
        if (!accepting) return;
        if (event.type === "started") {
          started = true;
          moveDraft(event.data);
          setActiveId(turn);
          setProject({ project: name, project_id });
          saveChoice(id, undefined);
          if (id) answers.current.delete(id);
          choose(turn);
        } else {
          reply = receive(reply, event);
          setPartial(reply);
        }
      });
      if (!started && current.current === turn) {
        moveDraft(conversation.id);
        choose(turn);
        saveChoice(id, undefined);
      }
      const failure = conversation.messages.at(-1)?.error;
      if (failure === "model_unavailable" || failure === "file_rejected") {
        if (failure === "model_unavailable" && installed(backend)) options.reloadChoices(backend);
        files.restore(turn, attachments);
        restoreDraft();
      }
      finish(turn, conversation);
    } catch (error) {
      options.staleAfterFailure(backend, failureOf(error));
      if (started) {
        reply = { ...reply, error: failureOf(error) };
        if (current.current === turn) setMessages([...history, reply]);
        else reportError(error);
      } else {
        const code = (error as ChatError | null)?.code;
        const reason = attachmentReason(error);
        setSendError(reason ? [tr.chatFiles.errors[reason], en.chatFiles.errors[reason]]
          : (code && sendFailures[code]) || failures[failureOf(error)]);
        setMessages(messages);
        files.restore(turn, attachments);
        if (source !== "card") restoreDraft();
      }
      finish(turn);
    } finally {
      accepting = false;
    }
  }
  function copyToNew() {
    if (!canSelect) return;
    const existing = drafts.current.get(undefined)?.text;
    const copied = [existing, draft].filter(Boolean).join("\n");
    if (copied) drafts.current.set(undefined, { text: copied });
    files.move(current.current, undefined);
    void select();
  }

  const updateProposal = useCallback((proposal: MemoryProposal) => {
    setMessages(items => items.map(item => item.proposal?.id === proposal.id ? { ...item, proposal } : item));
  }, []);

  return { draft, setDraft, updateProposal, project: following && prior.current ? prior.current : effectiveProject, savedProject,
    setChoice: (project?: Project | null) => saveChoice(current.current, project), answers, readError, retryRead: () => retry(n => n + 1),
    fileCards: files.cards(id), addFiles: (selected: File[]) => files.add(current.current, selected),
    removeFile: (card: DraftFile) => files.remove(current.current, card), filesForSend, canRetryRefusal,
    copyToNew, hasNewDraft: drafts.current.has(undefined) || files.cards(undefined).length > 0, id, activeId, unread, following, partial: following ? partial : undefined,
    thread, freshFrom, messages: (page || !loading) && revision === restoreRevision ? messages : [], loading, running, canSelect, select,
    send, deleted, announcement, sendError };
}
