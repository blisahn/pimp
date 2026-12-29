import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isMac } from "./platform";

export function openExternal(url: string) {
  return isMac() ? invoke<void>("open_external_url", { url }) : openUrl(url);
}
