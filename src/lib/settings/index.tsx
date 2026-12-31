import { backendNames, type ChatBackend } from "../chat";
import type { Id } from "../model";
import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { getMessages, type Language } from "../i18n/messages";
import { translateNotifications } from "../i18n/notifications";

export const views = ["list", "board", "timeline", "calendar"] as const;
export const themes = ["light", "dark", "black"] as const;
export const accents = ["indigo", "pink", "blue", "green", "orange"] as const;
export const groups = ["starred", "overdue", "due_today"] as const;
export type Group = typeof groups[number];

export interface Settings {
  /** The area shown on the Projects page. Without one, the first area. */
  area?: Id | "all";
  menuCollapsed?: boolean;
  chatOpen?: boolean;
  chatListHidden?: boolean;
  backend?: ChatBackend;
  /** The chosen model of each assistant. Without one, its default. */
  codex?: string;
  claude?: string;
  open_ai_api?: string;
  anthropic_api?: string;
  language: Language;
  folded: Group[];
  view: typeof views[number];
  hideDone: boolean;
  theme: typeof themes[number];
  accent: typeof accents[number];
}

const key = "pimp.settings";
const defaults: Settings = { language: "tr", folded: [], theme: "light", accent: "indigo", view: "list", hideDone: false };

// Only a first start follows the system. Saved settings from any version keep their language.
const systemLanguage = (): Language => navigator.language.toLowerCase().startsWith("tr") ? "tr" : "en";

export function readSettings(): Settings {
  try {
    const saved = localStorage.getItem(key);
    if (saved === null) return { ...defaults, language: systemLanguage() };
    const stored = JSON.parse(saved);
    return {
      area: stored?.area === "all" || Number.isSafeInteger(stored?.area) ? stored.area : undefined,
      menuCollapsed: stored?.menuCollapsed === true,
      chatOpen: stored?.chatOpen === true,
      chatListHidden: stored?.chatListHidden === true,
      backend: typeof stored?.backend === "string" && Object.hasOwn(backendNames, stored.backend) ? stored.backend : undefined,
      codex: typeof stored?.codex === "string" ? stored.codex : undefined,
      claude: typeof stored?.claude === "string" ? stored.claude : undefined,
      open_ai_api: typeof stored?.open_ai_api === "string" ? stored.open_ai_api : undefined,
      anthropic_api: typeof stored?.anthropic_api === "string" ? stored.anthropic_api : undefined,
      language: stored?.language === "en" ? "en" : defaults.language,
      folded: Array.isArray(stored?.folded) ? groups.filter(group => stored.folded.includes(group)) : [],
      theme: themes.find(theme => theme === stored?.theme) ?? defaults.theme,
      accent: accents.find(accent => accent === stored?.accent) ?? defaults.accent,
      view: views.find(view => view === stored?.view) ?? defaults.view,
      hideDone: stored?.hideDone === true,
    };
  } catch {
    return defaults;
  }
}

export function applyTheme(theme: Settings["theme"]) {
  document.documentElement.classList.toggle("dark", theme !== "light");
  document.documentElement.classList.toggle("black", theme === "black");
}

export function applyAccent(accent: Settings["accent"]) {
  document.documentElement.dataset.accent = accent;
}

export function applyLanguage(language: Language) {
  const changed = document.documentElement.lang !== language;
  document.documentElement.lang = language;
  document.title = getMessages(language).brand;
  if (changed) translateNotifications();
}

const Context = createContext<{
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
} | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState(readSettings);
  useLayoutEffect(() => applyTheme(settings.theme), [settings.theme]);
  useLayoutEffect(() => applyAccent(settings.accent), [settings.accent]);
  useLayoutEffect(() => applyLanguage(settings.language), [settings.language]);

  function update(patch: Partial<Settings>) {
    const next = { ...settings, ...patch };
    setSettings(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      // Keep the preference for this session when storage is blocked.
    }
  }

  return <Context.Provider value={{ settings, update }}>{children}</Context.Provider>;
}

export function useSettings() {
  const context = useContext(Context);
  if (!context) throw new Error("Missing SettingsProvider");
  return context;
}
