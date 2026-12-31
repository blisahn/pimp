import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import type { Action, BackupStatus, Change, DateString, Id, Memory, Snapshot } from "./model";

import type { ChatApi, ChatEvent } from "./chat";

export interface Api extends ChatApi {
  memorySkipCount(): Promise<number>;
  clearMemorySkips(): Promise<void>;
  memories(): Promise<Memory[]>;
  snapshot(): Promise<Snapshot>;
  /** Resolves to the created id or deletion token, if any. Rejects with an ApiError. */
  apply(action: Action, expected?: number): Promise<Id | null>;
  backupStatus(): Promise<BackupStatus>;
  restoreBackup(day: DateString): Promise<void>;
  history(limit: number, before?: Id | null): Promise<Change[]>;
  changes(ids: Id[]): Promise<Change[]>;
  dataVersion(): Promise<number>;
}

const native: Api = {
  memorySkipCount: () => invoke("memory_skip_count"),
  clearMemorySkips: () => invoke("clear_memory_skips"),
  chatProposal: (id, proposalId, action) => invoke("chat_proposal", { id, proposalId, action }),
  memories: () => invoke("memories"),
  snapshot: () => invoke("snapshot"),
  apply: (action, expected) => invoke("apply", { action, expected }),
  backupStatus: () => invoke("backup_status"),
  restoreBackup: (day) => invoke("restore_backup", { day }),
  history: (limit, before = null) => invoke("history", { limit, before }),
  changes: ids => invoke("changes", { ids }),
  dataVersion: () => invoke("data_version"),
  chatStatus: backend => invoke("chat_status", { backend }),
  chatSetKey: (backend, key) => invoke("chat_set_key", { backend, key }),
  chatClearKey: backend => invoke("chat_clear_key", { backend }),
  chatModels: () => invoke("chat_models"),
  chatModelChoices: backend => invoke("chat_model_choices", { backend }),
  chatList: async (query = "", signal) => {
    const searchId = crypto.randomUUID();
    const cancel = () => { void invoke("chat_cancel_search", { searchId }).catch(() => {}); };
    signal?.addEventListener("abort", cancel);
    try { return await invoke("chat_list", { query, searchId }); }
    finally { signal?.removeEventListener("abort", cancel); }
  },
  chatRename: (id, title) => invoke("chat_rename", { id, title }),
  chatOpen: id => invoke("chat_open", { id }),
  chatDelete: id => invoke("chat_delete", { id }),
  chatAttach: frame => invoke("chat_attach", frame),
  chatAttachment: id => invoke("chat_attachment", { id }),
  chatDiscard: id => invoke("chat_discard", { id }),
  chatSend: (request, onEvent) => {
    const channel = new Channel<ChatEvent>(onEvent);
    return invoke("chat_send", { request, channel });
  },
  chatStatusTurn: () => invoke("chat_status_turn"),
  chatCancel: () => invoke("chat_cancel"),
};

/** In a plain browser during development, use fictional local data. */
export async function loadApi(): Promise<Api> {
  if (isTauri() || !import.meta.env.DEV) return native;
  const [{ demo }, { demoChat }] = await Promise.all([import("./demo"), import("./demo-chat")]);
  return {
    ...demoChat(),
    snapshot: async () => demo,
    backupStatus: async () => ({ backups: [], last_failure: false }),
    dataVersion: async () => 1,
  };
}
