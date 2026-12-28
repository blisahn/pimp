import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Action, BackupStatus, Change, DateString, Id, Snapshot } from "./model";

export interface Api {
  snapshot(): Promise<Snapshot>;
  /** Resolves to the created id or deletion token, if any. Rejects with an ApiError. */
  apply(action: Action, expected?: number): Promise<Id | null>;
  backupStatus(): Promise<BackupStatus>;
  restoreBackup(day: DateString): Promise<void>;
  history(limit: number, before?: Id | null): Promise<Change[]>;
  dataVersion(): Promise<number>;
}

const native: Api = {
  snapshot: () => invoke("snapshot"),
  apply: (action, expected) => invoke("apply", { action, expected }),
  backupStatus: () => invoke("backup_status"),
  restoreBackup: (day) => invoke("restore_backup", { day }),
  history: (limit, before = null) => invoke("history", { limit, before }),
  dataVersion: () => invoke("data_version"),
};

/** In a plain browser during development, a read-only demo replaces the Rust core. */
export async function loadApi(): Promise<Api> {
  if (isTauri() || !import.meta.env.DEV) return native;
  const { demo, demoHistory } = await import("./demo");
  return {
    snapshot: async () => demo,
    backupStatus: async () => ({ backups: [], last_failure: false }),
    restoreBackup: async () => { throw { code: "backup" }; },
    apply: async () => {
      throw { code: "invalid", message: "The browser demo is read-only." };
    },
    history: async (limit, before) => before ? [] : demoHistory.slice(0, limit),
    dataVersion: async () => 1,
  };
}
