import type { ApiError, Id, Memory, MemoryFields } from "./model";

export type ApiBackend = "open_ai_api" | "anthropic_api";
export type InstalledBackend = "codex" | "claude";
export type ChatBackend = ApiBackend | InstalledBackend;
export type ConversationId = string;

export type ChatFailure =
  | "interrupted" | "cancelled" | "missing" | "timeout" | "protocol" | "unsafe"
  | "program" | "lost_session" | "storage" | "not_signed_in" | "no_key"
  | "key_rejected" | "no_credit" | "rate_limited" | "usage_limit" | "provider_unreachable"
  | "provider_overloaded" | "refused" | "answer_cut_off" | "context_window_exceeded"
  | "unknown_stop_reason" | "too_many_steps" | "keyring_unavailable" | "invalid_key"
  | "encrypted_reasoning_rejected" | "empty_answer" | "model_unavailable" | "too_old" | "file_rejected";

export type AttachmentKind = "image" | "pdf" | "document" | "text";
export interface Attachment {
  id: string;
  name: string;
  kind: AttachmentKind;
  media_type: string;
  size: number;
  pages: number | null;
}

export type AttachmentReason =
  | "invalid_frame" | "unsupported_type" | "invalid_document" | "too_large"
  | "too_many_files" | "too_many_pages" | "missing" | "not_staged" | "no_preview" | "empty_message";
export type ChatAttachmentError = { code: "chat_attachment"; reason: AttachmentReason };

/** A model of an installed program: what to pass to it and what to show. */
export interface ModelChoice { id: string; name: string }

export type ChatError =
  | ApiError
  | ChatAttachmentError
  | { code: "chat_busy" | "chat_storage" | "chat_damaged" | "chat_not_found" | "chat_worker" }
  | { code: "chat_failure"; failure: ChatFailure };

export type ChatStatus =
  | { type: "ready"; data: string }
  | { type: "not_installed" | "not_signed_in" | "too_old" | "api_ready" | "no_key" | "key_rejected" };

export interface Pricing {
  input_usd_per_million: number;
  output_usd_per_million: number;
}

export interface ApiModels {
  backend: ApiBackend;
  default: string;
  prices_checked: string;
  choices: {
    id: string;
    pricing: Pricing;
    long_prompt: { above_input_tokens: number; pricing: Pricing } | null;
  }[];
}

export interface ChatNote { from: number; to: number | null }

export interface ChatStep {
  at: number;
  tool: string;
  state: "running" | "finished" | "failed";
}

export type ChatNotice = "history_shortened" | "session_lost" | "retrying" | "compacted" | "api_session_restarted"
  | "pdf_pictures_omitted" | "earlier_files_rejected";

export interface Question {
  title: string;
  options: string[];
  multiple: boolean;
}

export interface MemoryProposal {
  id: string;
  fields: MemoryFields;
  project_name: string | null;
  before: Memory | null;
  saved: Memory | null;
  outcome: "open" | "saved" | "skipped" | "undone";
  issue: "full" | "changed" | "restored" | null;
}

export type ProposalAction = { type: "save"; fields?: MemoryFields; as_new: boolean } | { type: "skip" | "undo" };

export interface ChatMessage {
  proposal?: MemoryProposal;
  questions: Question[];
  role: "user" | "assistant";
  text: string;
  context: string | null;
  project_changed?: boolean;
  attachments?: Attachment[];
  steps: ChatStep[];
  notes: ChatNote[];
  error: ChatFailure | null;
  backend: ChatBackend | null;
  model: string | null;
  notices: ChatNotice[];
  change_ids: Id[];
}

export interface ChatSummary {
  id: ConversationId;
  title: string;
  created: number;
  updated: number;
}

export interface Conversation extends ChatSummary {
  project: string | null;
  project_id: Id | null;
  messages: ChatMessage[];
}

export type ChatEntry =
  | ({ type: "summary"; project: string | null; unanswered: boolean } & ChatSummary)
  | { type: "damaged"; id: ConversationId | null };

export type ChatEvent =
  | { type: "started"; data: ConversationId }
  | { type: "text"; data: string }
  | { type: "questions"; data: Question[] }
  | { type: "note"; data: [number, ChatNote] }
  | { type: "text_replaced"; data: [string, ChatStep[], ChatNote[]] }
  | { type: "step_started" | "step_finished"; data: [index: number, step: ChatStep] }
  | { type: "notice"; data: ChatNotice }
  | { type: "failed"; data: ChatFailure }
  | { type: "done" };

export type ChatTurnStatus = { type: "idle" } | { type: "running"; id: ConversationId | null };

export type ChatProjectChoice = { type: "keep" | "general" } | { type: "project"; id: Id };

export interface ChatSendRequest {
  id?: ConversationId | null;
  backend: ChatBackend;
  model?: string | null;
  text: string;
  project?: ChatProjectChoice;
  attachments?: string[];
}

export interface ChatApi {
  chatAttach(frame: Uint8Array): Promise<Attachment>;
  chatAttachment(id: string): Promise<ArrayBuffer>;
  chatDiscard(id: string): Promise<void>;
  chatStatus(backend: ChatBackend): Promise<ChatStatus>;
  chatSetKey(backend: ApiBackend, key: string): Promise<void>;
  chatClearKey(backend: ApiBackend): Promise<void>;
  chatModels(): Promise<ApiModels[]>;
  chatModelChoices(backend: InstalledBackend): Promise<ModelChoice[]>;
  chatRename(id: ConversationId, title: string): Promise<void>;
  chatList(query?: string, signal?: AbortSignal): Promise<ChatEntry[]>;
  chatProposal(id: ConversationId, proposalId: string, action: ProposalAction): Promise<MemoryProposal>;
  chatOpen(id: ConversationId): Promise<Conversation>;
  chatDelete(id: ConversationId): Promise<{ remaining_programs: InstalledBackend[]; remaining_files: boolean }>;
  chatSend(request: ChatSendRequest, onEvent: (event: ChatEvent) => void): Promise<Conversation>;
  chatStatusTurn(): Promise<ChatTurnStatus>;
  chatCancel(): Promise<void>;
}

export const backendNames: Record<ChatBackend, string> = {
  codex: "Codex", claude: "Claude Code", open_ai_api: "OpenAI API", anthropic_api: "Anthropic API",
};
