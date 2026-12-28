import { ChatSettings } from "@/chat/ChatSettings";
import type { Options } from "@/chat/options";
import { useI18n } from "@/lib/i18n";
import { useWords } from "@/chat/words";
import { useId } from "react";
import { Settings } from "lucide-react";
import { accents, themes, useSettings } from "@/lib/settings";
import { useApp } from "@/lib/state";
import { Backups } from "./Backups";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "./ui/dialog";

export function SettingsDialog({ options, onRestored }: { options: Options; onRestored: () => void }) {
  const w = useWords();
  const { t } = useI18n();
  const { settings, update } = useSettings();
  const { snapshot, loading, backupStatus, restoreBackup } = useApp();
  const { dialog: open, setDialog: setOpen } = options;
  const accentHint = useId();
  const black = settings.theme === "black";
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger className="settings-trigger"><Settings size={18}/>{t.settings}</DialogTrigger>
    <DialogContent aria-describedby={undefined} className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
      <DialogTitle>{t.settings}</DialogTitle>
      <fieldset className="flex gap-6">
        <legend className="mb-2 font-medium">{t.theme}</legend>
        {themes.map(theme =>
          <label key={theme} className="flex cursor-pointer items-center gap-2 py-2">
            <input type="radio" name="theme" value={theme} checked={settings.theme === theme}
              onChange={() => update({ theme })}/>{t.themes[theme]}
          </label>)}
      </fieldset>
      <fieldset className="flex min-w-0 flex-wrap gap-x-4 gap-y-1" disabled={black}
        aria-describedby={black ? accentHint : undefined}>
        <legend className="mb-2 font-medium">{t.accentColor}</legend>
        {accents.map(accent =>
          <label key={accent} className="flex cursor-pointer items-center gap-2 whitespace-nowrap py-1 has-[:disabled]:cursor-default has-[:disabled]:text-muted-foreground">
            <input type="radio" name="accent" value={accent} checked={settings.accent === accent}
              onChange={() => update({ accent })}/>
            <span className="accent-swatch" data-swatch={accent} aria-hidden="true"/>
            {t.accents[accent]}
          </label>)}
        {black && <p id={accentHint} className="w-full text-sm text-muted-foreground">{t.accentDisabledInBlack}</p>}
      </fieldset>
      <fieldset className="flex gap-6">
        <legend className="mb-2 font-medium">{t.language}</legend>
        {(["tr", "en"] as const).map(language =>
          <label key={language} lang={language} className="flex cursor-pointer items-center gap-2 py-2">
            <input type="radio" name="language" value={language} checked={settings.language === language}
              onChange={() => update({ language })}/>{t.languages[language]}
          </label>)}
      </fieldset>
      <ChatSettings options={options}/>
      {options.running && <p role="status">{w("Yedeği geri yüklemek için sohbet yanıtının bitmesini bekle veya yanıtı durdur.",
        "Wait for the chat to finish or stop it before restoring a backup.")}</p>}
      <Backups snapshot={snapshot} loadStatus={backupStatus} busy={loading || options.running} restore={async day => {
        const restored = await restoreBackup(day);
        if (restored) { onRestored(); setOpen(false); }
        return restored;
      }}/>
    </DialogContent>
  </Dialog>;
}
