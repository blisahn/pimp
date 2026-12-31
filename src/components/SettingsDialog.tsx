import { RailHint } from "@/components/RailHint";
import { ChatSection, KeySection } from "@/chat/ChatSettings";
import type { Options, Section } from "@/chat/options";
import { useI18n } from "@/lib/i18n";
import { useWords } from "@/chat/words";
import { useId, useSyncExternalStore } from "react";
import { Tabs } from "radix-ui";
import { MemoryList } from "./MemoryList";
import { Brain, DatabaseBackup, KeyRound, Languages, MessageCircle, Palette, Settings } from "lucide-react";
import { accents, themes, useSettings } from "@/lib/settings";
import { useApp } from "@/lib/state";
import { Backups } from "./Backups";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "./ui/dialog";
import { Toaster } from "./ui/sonner";
import "./settings.css";

const sections = [
  ["appearance", Palette], ["language", Languages], ["chat", MessageCircle], ["memory", Brain], ["keys", KeyRound], ["backups", DatabaseBackup],
] as const;

const narrowQuery = "(width < 640px)";
function watchWidth(change: () => void) {
  const media = matchMedia(narrowQuery);
  media.addEventListener("change", change);
  return () => media.removeEventListener("change", change);
}

function Appearance() {
  const { t } = useI18n();
  const { settings, update } = useSettings();
  const accentHint = useId();
  const black = settings.theme === "black";
  return <>
    <fieldset className="grid grid-cols-3 gap-3">
      <legend className="mb-2 font-medium">{t.theme}</legend>
      {themes.map(theme =>
        <label key={theme} className="choice grid gap-2 p-2 text-center">
          <input type="radio" className="sr-only" name="theme" value={theme} checked={settings.theme === theme}
            onChange={() => update({ theme })}/>
          <span className="theme-preview" data-preview={theme} aria-hidden="true"><i/></span>
          {t.themes[theme]}
        </label>)}
    </fieldset>
    <fieldset className="flex min-w-0 flex-wrap gap-2" disabled={black} aria-describedby={black ? accentHint : undefined}>
      <legend className="mb-2 font-medium">{t.accentColor}</legend>
      {accents.map(accent =>
        <label key={accent} className="choice flex items-center gap-2 whitespace-nowrap px-3 py-2">
          <input type="radio" className="sr-only" name="accent" value={accent} checked={settings.accent === accent}
            onChange={() => update({ accent })}/>
          <span className="accent-swatch" data-swatch={accent} aria-hidden="true"/>
          {t.accents[accent]}
        </label>)}
      {black && <p id={accentHint} className="w-full text-muted-foreground">{t.accentDisabledInBlack}</p>}
    </fieldset>
  </>;
}

function Language() {
  const { t } = useI18n();
  const { settings, update } = useSettings();
  return <fieldset className="grid gap-2">
    <legend className="sr-only">{t.language}</legend>
    {(["tr", "en"] as const).map(language =>
      <label key={language} lang={language} className="choice flex items-center gap-3 px-4 py-3">
        <input type="radio" name="language" value={language} checked={settings.language === language}
          onChange={() => update({ language })}/>{t.languages[language]}
      </label>)}
  </fieldset>;
}

interface Props { options: Options; onRestored: () => void }

// Mounted only while the window is open, so an unsaved key is dropped with it.
function Sections({ options, onRestored }: Props) {
  const w = useWords();
  const { settings } = useSettings();
  const { t } = useI18n();
  const { snapshot, loading, backupStatus, restoreBackup } = useApp();
  const narrow = useSyncExternalStore(watchWidth, () => matchMedia(narrowQuery).matches);
  function body(section: Section) {
    switch (section) {
      case "appearance": return <Appearance/>;
      case "language": return <Language/>;
      case "chat": return <ChatSection options={options}/>;
      case "memory": return <MemoryList/>;
      case "keys": return <KeySection options={options}/>;
      case "backups": return <>
        {options.running && <p role="status">{w("Yedeği geri yüklemek için sohbet yanıtının bitmesini bekle veya yanıtı durdur.",
          "Wait for the chat to finish or stop it before restoring a backup.")}</p>}
        <Backups embedded snapshot={snapshot} loadStatus={backupStatus} busy={loading || options.running} restore={async day => {
          const restored = await restoreBackup(day);
          if (restored) { onRestored(); options.setDialog(false); }
          return restored;
        }}/>
      </>;
    }
  }
  return <Tabs.Root className="settings-tabs" orientation={narrow ? "horizontal" : "vertical"}
    value={options.section} onValueChange={value => options.setSection(value as Section)}>
    <div className="settings-side">
      <DialogTitle>{t.settings}</DialogTitle>
      <Tabs.List className="settings-menu" aria-label={t.settings}>
        {sections.map(([id, Icon]) => <Tabs.Trigger key={id} value={id}><Icon size={16}/>{t.settingsSections[id]}</Tabs.Trigger>)}
      </Tabs.List>
    </div>
    {sections.map(([id]) => <Tabs.Content key={id} value={id} className="settings-pane">
      <h2>{t.settingsSections[id]}</h2>
      <div className="settings-body">{body(id)}</div>
    </Tabs.Content>)}
    {/* The modal blocks interaction with the main window's Undo button. */}
    <div className="absolute">
      <Toaster id="settings" theme={settings.theme === "black" ? "dark" : settings.theme}
        position="bottom-right" containerAriaLabel={t.notifications}/>
    </div>
  </Tabs.Root>;
}

export function SettingsDialog({ options, onRestored }: Props) {
  const { t } = useI18n();
  return <Dialog open={options.dialog} onOpenChange={open => {
    if (open) options.setSection("appearance");
    options.setDialog(open);
  }}>
    <RailHint label={t.settings}>
      <DialogTrigger className="settings-trigger" aria-label={t.settings}><Settings size={18}/><span>{t.settings}</span></DialogTrigger>
    </RailHint>
    <DialogContent aria-describedby={undefined} className="settings-window" onOpenAutoFocus={event => {
      event.preventDefault();
      (event.currentTarget as HTMLElement).querySelector<HTMLElement>("[role=tab][aria-selected=true]")?.focus();
    }}>
      {options.dialog && <Sections options={options} onRestored={onRestored}/>}
    </DialogContent>
  </Dialog>;
}
