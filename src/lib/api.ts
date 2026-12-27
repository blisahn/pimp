import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Action, Id, Snapshot } from "./model";

export interface Api {
  snapshot(): Promise<Snapshot>;
  /** Resolves to the created id or deletion token, if any. Rejects with an ApiError. */
  apply(action: Action): Promise<Id | null>;
}

const native: Api = {
  snapshot: () => invoke("snapshot"),
  apply: (action) => invoke("apply", { action }),
};

/** In a plain browser during development, a read-only demo replaces the Rust core. */
export async function loadApi(): Promise<Api> {
  if (isTauri() || !import.meta.env.DEV) return native;
  const { demo } = await import("./demo");
  return {
    snapshot: async () => demo,
    apply: async () => {
      throw { code: "invalid", message: "The browser demo is read-only." };
    },
  };
}
