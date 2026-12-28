import { useId, useState } from "react";
import { CircleAlert, CircleCheck, CircleDashed, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useI18n } from "@/lib/i18n";
import { useSettings } from "@/lib/settings";
import { useApp } from "@/lib/state";
import type { ApiBackend, ChatBackend, InstalledBackend, Pricing } from "@/lib/chat";
import { failures, names, useWords } from "./words";
import { ready, type Options, type Probe } from "./options";

function KeyEditor({ b, options }: { b: ApiBackend; options: Options }) {
  const w = useWords();
  const { t, dates } = useI18n();
  const { client } = useApp();
  const { update } = useSettings();
  const [replace, setReplace] = useState(false);
  const modelId = useId();
  const group = options.catalog?.find(g => g.backend === b);
  const choice = group?.choices.find(c => c.id === options.model(b));
  const saved = options.saved[b];
  const cost = (p: Pricing) => w("Giriş", "Input") + " $" + p.input_usd_per_million
    + " · " + w("Çıkış", "Output") + " $" + p.output_usd_per_million;
  return <>
    <fieldset disabled={options.running || options.saving[b]} className="flex min-w-0 flex-wrap items-center gap-2">
      {saved && !replace ? <>
        <span className="mr-auto">{w("Anahtar kayıtlı", "Key saved")}</span>
        <Button size="sm" variant="outline" onClick={() => setReplace(true)}>{w("Değiştir", "Replace")}</Button>
        <Button size="sm" variant="ghost" onClick={() => options.changeKey(b, client.chatClearKey(b), false)}>{w("Kaldır", "Remove")}</Button>
      </> : options.status[b] && <form className="flex w-full flex-wrap gap-2" onSubmit={event => {
        event.preventDefault();
        const input = event.currentTarget.querySelector("input")!;
        const operation = client.chatSetKey(b, input.value);
        input.value = "";
        setReplace(false);
        void options.changeKey(b, operation, true);
      }}>
        <Input type="password" autoComplete="new-password" required className="min-w-0 flex-1"
          aria-label={names[b] + w(" anahtarı", " key")} placeholder={w("API anahtarı", "API key")}/>
        <Button>{t.save}</Button>
        {replace && <Button type="button" variant="ghost" onClick={() => setReplace(false)}>{t.cancel}</Button>}
      </form>}
    </fieldset>
    {group && choice && <div className="grid min-w-0 justify-items-start gap-2 border-t pt-3">
      <div className="flex max-w-full items-center gap-3">
        <label htmlFor={modelId}>Model</label>
        <Select disabled={options.running} value={choice.id} onValueChange={value => update({ [b]: value })}>
          <SelectTrigger id={modelId} className="min-w-0"><SelectValue/></SelectTrigger>
          <SelectContent>
            {group.choices.map(c => <SelectItem key={c.id} value={c.id}>{c.id}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <small className="text-muted-foreground">{w("Milyon token başına", "Per million tokens")} · {dates.date(group.prices_checked)} · {cost(choice.pricing)}</small>
      {choice.long_prompt && <small className="text-muted-foreground">{choice.long_prompt.above_input_tokens}+ {w("giriş tokenı", "input tokens")} · {cost(choice.long_prompt.pricing)}</small>}
      {choice.id === "claude-opus-5-6" && <p>{w("Opus 5.6 API ile Anthropic verileri 30 gün saklar.", "With the Opus 5.6 API, Anthropic keeps data for 30 days.")}</p>}
    </div>}
  </>;
}

function Mark({ probe }: { probe?: Probe }) {
  const look = "row-span-2 mt-0.5 size-4.5";
  if (!probe) return <LoaderCircle aria-hidden="true" className={look + " text-muted-foreground motion-safe:animate-spin"}/>;
  if (ready(probe)) return <CircleCheck aria-hidden="true" className={look + " text-(--pine)"}/>;
  if (probe.type === "not_installed" || probe.type === "no_key")
    return <CircleDashed aria-hidden="true" className={look + " text-muted-foreground"}/>;
  return <CircleAlert aria-hidden="true" className={look + " text-(--amber)"}/>;
}

function Provider({ b, options }: { b: ChatBackend; options: Options }) {
  const w = useWords();
  const probe = options.saving[b] ? undefined : options.status[b];
  function describe() {
    if (!probe) return w("Kontrol ediliyor…", "Checking…");
    switch (probe.type) {
      case "ready": return w("Hazır", "Ready") + " · " + probe.data;
      case "api_ready": return w("Hazır", "Ready");
      case "not_installed": return w("Kurulu değil", "Not installed");
      case "not_signed_in": return w("Oturum kapalı. Terminalde çalıştır", "Signed out. Run in a terminal") + " · " + (b === "codex" ? "codex login" : "claude auth login");
      case "too_old": return w("Sürüm eski. Güncelle.", "Version too old. Update it.");
      case "error": return w(...failures[probe.failure]);
      default: return w(...failures[probe.type]);
    }
  }
  return <div className="grid min-w-0 gap-3 rounded-xl border p-4">
    <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3">
      <Mark probe={probe}/>
      <strong>{names[b]}</strong>
      <span role="status" className="text-muted-foreground">{describe()}</span>
    </div>
    {b !== "codex" && b !== "claude" && <KeyEditor b={b} options={options}/>}
  </div>;
}

const installed: InstalledBackend[] = ["codex", "claude"];
const apis: ApiBackend[] = ["open_ai_api", "anthropic_api"];

export function ChatSection({ options }: { options: Options }) {
  const w = useWords();
  return <>
    <div className="grid gap-2">
      <p>{w("Soruların ve asistanın okuduğu proje verileri seçtiğin sağlayıcıya gönderilir.",
        "Your questions and the project data the assistant reads go to your chosen provider.")}</p>
      <p className="text-muted-foreground">{w("Kurulu programlar aboneliğini kullanır. API ile her mesaj ücretlidir. Eski mesajlar tekrar gönderildiği için uzun sohbetler daha pahalıdır.",
        "Installed programs use your plan. APIs bill each message. Longer chats cost more because earlier messages are sent again.")}</p>
    </div>
    <div className="grid min-w-0 gap-2">
      <h3 className="font-medium">{w("Kurulu programlar", "Installed programs")}</h3>
      {installed.map(b => <Provider key={b} b={b} options={options}/>)}
    </div>
  </>;
}

export function KeySection({ options }: { options: Options }) {
  const w = useWords();
  return <>
    {options.running && <p role="status">{w("API ayarlarını değiştirmek için yanıtın bitmesini bekle veya yanıtı durdur.",
      "Wait for the reply to finish or stop it before changing API settings.")}</p>}
    {apis.map(b => <Provider key={b} b={b} options={options}/>)}
  </>;
}
