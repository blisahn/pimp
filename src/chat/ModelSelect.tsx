import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { ChatBackend } from "@/lib/chat";
import { useSettings } from "@/lib/settings";
import type { Options } from "./options";
import { useWords } from "./words";

/** The model of one assistant, beside the assistant list in the composer. */
export function ModelSelect({ backend, options }: { backend: ChatBackend; options: Options }) {
  const w = useWords();
  const { settings, update } = useSettings();
  const stored = settings[backend];
  const choices = options.choices(backend) ?? [];
  // Keep the stored model visible while its list is not known.
  const listed = stored && !choices.length ? [{ id: stored, name: stored }] : choices;
  const fallback = w("Varsayılan", "Default");
  // No value for a model that is gone, so that choosing Default replaces it.
  return <Select value={options.gone(backend) ? "" : stored ?? "default"} disabled={options.running}
    onValueChange={value => { if (value) update({ [backend]: value === "default" ? undefined : value }); }}>
    <SelectTrigger size="sm" className="chat-select" aria-label="Model">
      <SelectValue placeholder={fallback}/>
    </SelectTrigger>
    <SelectContent side="top" align="start" sideOffset={6} className="chat-options">
      <SelectItem value="default">{fallback}</SelectItem>
      {listed.map(c => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
    </SelectContent>
  </Select>;
}
