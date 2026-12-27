import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Action, BackupStatus, DateString, Id, Snapshot } from "./model";

export interface Api {
  snapshot(): Promise<Snapshot>;
  /** Resolves to the created id or deletion token, if any. Rejects with an ApiError. */
  apply(action: Action): Promise<Id | null>;
  backupStatus(): Promise<BackupStatus>;
  restoreBackup(day: DateString): Promise<void>;
}

const native: Api = {
  snapshot: () => invoke("snapshot"),
  apply: (action) => invoke("apply", { action }),
  backupStatus: () => invoke("backup_status"),
  restoreBackup: (day) => invoke("restore_backup", { day }),
};

/** In a plain browser during development, a read-only demo replaces the Rust core. */
export async function loadApi(): Promise<Api> {
  if (isTauri() || !import.meta.env.DEV) return native;
  const { demo } = await import("./demo");
  return {
    snapshot: async () => demo,
    backupStatus: async () => ({ backups: [], last_failure: false }),
    restoreBackup: async () => { throw { code: "backup" }; },
    apply: async () => {
      throw { code: "invalid", message: "The browser demo is read-only." };
    },
  };
}
