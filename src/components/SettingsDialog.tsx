import { Settings } from "lucide-react";
import { useSettings } from "@/lib/settings";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "./ui/dialog";

export function SettingsDialog() {
  const { settings, update } = useSettings();
  return <Dialog>
    <DialogTrigger className="settings-trigger"><Settings size={18}/>Ayarlar</DialogTrigger>
    <DialogContent aria-describedby={undefined}>
      <DialogTitle>Ayarlar</DialogTitle>
      <fieldset className="flex gap-6">
        <legend className="mb-2 font-medium">Tema</legend>
        {([["light", "Açık"], ["dark", "Koyu"]] as const).map(([theme, name]) =>
          <label key={theme} className="flex cursor-pointer items-center gap-2 py-2">
            <input type="radio" name="theme" value={theme} checked={settings.theme === theme}
              onChange={() => update({ theme })}/>{name}
          </label>)}
      </fieldset>
    </DialogContent>
  </Dialog>;
}
