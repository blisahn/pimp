import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";

export const views = ["list", "board", "timeline", "calendar"] as const;
export const groups = ["starred", "overdue", "due_today", "upcoming", "done_today"] as const;
export type Group = typeof groups[number];

export interface Settings {
  folded: Group[];
  view: typeof views[number];
  hideDone: boolean;
  theme: "light" | "dark";
}

const key = "pimp.settings";
const defaults: Settings = { folded: [], theme: "light", view: "list", hideDone: false };

export function readSettings(): Settings {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? "{}");
    return {
      folded: Array.isArray(stored?.folded) ? groups.filter(group => stored.folded.includes(group)) : [],
      theme: stored?.theme === "dark" ? "dark" : defaults.theme,
      view: views.find(view => view === stored?.view) ?? defaults.view,
      hideDone: stored?.hideDone === true,
    };
  } catch {
    return defaults;
  }
}

export function applyTheme(theme: Settings["theme"]) {
  document.documentElement.classList.toggle("dark", theme === "dark");
}

const Context = createContext<{
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
} | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState(readSettings);
  useLayoutEffect(() => applyTheme(settings.theme), [settings.theme]);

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
