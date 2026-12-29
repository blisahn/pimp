import { useEffect, useRef, useState } from "react";
import type { Attachment, AttachmentReason, ChatApi } from "@/lib/chat";
import { attachmentLimits as limits, attachmentName, attachmentReason } from "@/lib/attachmentFrame";
import { notifyError } from "@/lib/i18n/notifications";
import { prepareAttachment, type LocalAttachmentIssue } from "./prepareAttachment";

type Owner = string | undefined;
export type AttachmentIssue = AttachmentReason | LocalAttachmentIssue;

export interface DraftFile {
  key: number;
  name: string;
  size: number;
  attachment?: Attachment;
  error?: AttachmentIssue;
}

export function fileIssue(error: unknown): AttachmentIssue {
  if ((error as { code?: string } | null)?.code === "chat_not_found") return "missing";
  return attachmentReason(error) ?? (error as { local?: LocalAttachmentIssue } | null)?.local ?? "read_failed";
}

export function draftLimit(cards: ReadonlyArray<DraftFile>): AttachmentReason | undefined {
  const files = cards.filter(file => !file.error);
  if (files.length > limits.files) return "too_many_files";
  if (files.reduce((sum, file) => sum + file.size, 0) > limits.messageBytes) return "too_large";
  if (files.reduce((sum, file) => sum + (file.attachment?.pages ?? 0), 0) > limits.messagePages) return "too_many_pages";
}

export function useAttachmentDrafts(client: ChatApi) {
  const drafts = useRef(new Map<Owner, DraftFile[]>());
  const jobs = useRef(new Map<DraftFile, { file: File; controller: AbortController }>());
  const draining = useRef(false);
  const nextKey = useRef(0);
  const [, refresh] = useState(0);
  const changed = () => refresh(value => value + 1);

  const cards = (owner: Owner) => drafts.current.get(owner) ?? [];
  function replace(owner: Owner, value: DraftFile[]) {
    if (value.length) drafts.current.set(owner, value);
    else drafts.current.delete(owner);
    changed();
  }

  function discard(id: string, showError = true) {
    void client.chatDiscard(id).catch(error => {
      const issue = fileIssue(error);
      if (issue !== "not_staged" && showError) notifyError(t => t.chatFiles.errors[issue]);
    });
  }

  useEffect(() => () => {
    for (const job of jobs.current.values()) job.controller.abort();
    jobs.current.clear();
    for (const list of drafts.current.values()) {
      for (const card of list) if (card.attachment) discard(card.attachment.id, false);
    }
    drafts.current.clear();
  }, [client]);

  function limitsFor(card: DraftFile) {
    const list = [...drafts.current.values()].find(list => list.includes(card)) ?? [];
    const others = list.filter(other => other !== card && other.attachment);
    return {
      bytes: limits.messageBytes - others.reduce((sum, other) => sum + other.size, 0),
      pages: limits.messagePages - others.reduce((sum, other) => sum + (other.attachment?.pages ?? 0), 0),
      full: others.length >= limits.files,
    };
  }

  async function drain() {
    if (draining.current) return;
    draining.current = true;
    try {
      for (const [card, job] of jobs.current) {
        const { file, controller: { signal } } = job;
        try {
          const allowed = limitsFor(card);
          if (allowed.full) {
            card.error = "too_many_files";
            continue;
          }
          const frame = await prepareAttachment(file, allowed.bytes, allowed.pages, signal);
          signal.throwIfAborted();
          const staged = await client.chatAttach(frame);
          if (signal.aborted) {
            discard(staged.id, false);
            continue;
          }
          // The draft may have moved while the file was being processed.
          const current = limitsFor(card);
          if (current.full || staged.size > current.bytes || (staged.pages ?? 0) > current.pages) {
            discard(staged.id, false);
            card.error = current.full ? "too_many_files" : staged.size > current.bytes ? "too_large" : "too_many_pages";
          } else {
            card.attachment = staged;
            card.name = staged.name;
            card.size = staged.size;
          }
        } catch (error) {
          if (!signal.aborted) card.error = fileIssue(error);
        } finally {
          jobs.current.delete(card);
          if (!signal.aborted) changed();
        }
      }
    } finally {
      draining.current = false;
    }
  }

  function add(owner: Owner, files: readonly File[]) {
    if (!files.length) return;
    const next = [...cards(owner)];
    // Keep the list bounded even if an entire folder is dropped.
    const space = Math.max(0, limits.files - next.length);
    for (const file of files.slice(0, space)) {
      const card: DraftFile = { key: nextKey.current++, name: attachmentName(file.name), size: file.size };
      next.push(card);
      if (file.size > limits.messageBytes) card.error = "too_large";
      else jobs.current.set(card, { file, controller: new AbortController() });
    }
    if (files.length > space && !next.some(card => card.error === "too_many_files")) {
      const extra = files[space]!;
      next.push({ key: nextKey.current++, name: attachmentName(extra.name), size: extra.size, error: "too_many_files" });
    }
    replace(owner, next);
    void drain();
  }

  function remove(owner: Owner, card: DraftFile) {
    jobs.current.get(card)?.controller.abort();
    jobs.current.delete(card);
    replace(owner, cards(owner).filter(file => file !== card));
    if (card.attachment) discard(card.attachment.id);
  }

  function discardDraft(owner: Owner) {
    for (const card of cards(owner)) {
      jobs.current.get(card)?.controller.abort();
      jobs.current.delete(card);
      if (card.attachment) discard(card.attachment.id);
    }
    replace(owner, []);
  }

  function move(from: Owner, to: Owner) {
    if (from === to || !cards(from).length) return;
    const ids = new Set(cards(to).map(card => card.attachment?.id).filter(Boolean));
    replace(to, [...cards(to), ...cards(from).filter(card => !card.attachment || !ids.has(card.attachment.id))]);
    replace(from, []);
  }

  function restore(owner: Owner, attachments: Attachment[]) {
    if (!attachments.length) return;
    const present = new Set(cards(owner).map(card => card.attachment?.id));
    replace(owner, [...attachments.filter(file => !present.has(file.id)).map(file => ({
      key: nextKey.current++, name: file.name, size: file.size, attachment: file,
    })), ...cards(owner)]);
  }

  function consume(owner: Owner, attachments: Attachment[]) {
    const sent = new Set(attachments.map(file => file.id));
    replace(owner, cards(owner).filter(card => !card.attachment || !sent.has(card.attachment.id)));
  }

  return { cards, add, remove, discardDraft, move, restore, consume };
}
