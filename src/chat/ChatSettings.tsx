import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { useSettings } from "@/lib/settings";
import { useApp } from "@/lib/state";
import type { ApiBackend, ChatBackend, Pricing } from "@/lib/chat";
import { failures, names, useWords } from "./words";
import { backends, type Options } from "./options";

function KeyEditor({ b, options }: { b: ApiBackend; options: Options }) {
  const w = useWords();
  const { t, dates } = useI18n();
  const { client } = useApp();
  const { update } = useSettings();
  const [replace, setReplace] = useState(false);
  const group = options.catalog.find(g => g.backend === b);
  const choice = group?.choices.find(c => c.id === options.model(b));
  const saved = options.saved[b];
  const cost = (p: Pricing) => w("Giriş", "Input") + " $" + p.input_usd_per_million
    + " · " + w("Çıkış", "Output") + " $" + p.output_usd_per_million;
  return <>
    <fieldset disabled={options.saving[b]} className="flex flex-wrap items-center gap-2">
      {saved && !replace ? <>
        <span>{w("Anahtar kayıtlı", "Key saved")}</span>
        <Button size="sm" variant="outline" onClick={() => setReplace(true)}>{w("Değiştir", "Replace")}</Button>
        <Button size="sm" variant="ghost" onClick={() => options.changeKey(b, client.chatClearKey(b), false)}>{w("Kaldır", "Remove")}</Button>
      </> : options.status[b] && <form className="flex flex-wrap gap-2" onSubmit={event => {
        event.preventDefault();
        const input = event.currentTarget.querySelector("input")!;
        const operation = client.chatSetKey(b, input.value);
        input.value = "";
        setReplace(false);
        void options.changeKey(b, operation, true);
      }}>
        <input type="password" autoComplete="new-password" required className="min-w-0 flex-1 rounded-lg border px-2"
          aria-label={names[b] + w(" anahtarı", " key")} placeholder={w("API anahtarı", "API key")}/>
        <Button size="sm">{t.save}</Button>
        {replace && <Button type="button" variant="ghost" onClick={() => setReplace(false)}>{t.cancel}</Button>}
      </form>}
    </fieldset>
    {group && choice && <>
      <label>Model <select className="rounded border bg-background p-1" value={choice.id}
        onChange={e => update({ [b]: e.target.value })}>
        {group.choices.map(c => <option key={c.id}>{c.id}</option>)}
      </select></label>
      <small>{w("Milyon token başına", "Per million tokens")} · {dates.date(group.prices_checked)} · {cost(choice.pricing)}</small>
      {choice.long_prompt && <small>{choice.long_prompt.above_input_tokens}+ {w("giriş tokenı", "input tokens")} · {cost(choice.long_prompt.pricing)}</small>}
      {choice.id === "claude-opus-5-6" && <p>{w("Opus 5.6 API ile Anthropic verileri 30 gün saklar.", "With the Opus 5.6 API, Anthropic keeps data for 30 days.")}</p>}
    </>}
  </>;
}

export function ChatSettings({ options }: { options: Options }) {
  const w = useWords();
  function describe(b: ChatBackend) {
    const s = options.status[b];
    if (!s || ((b === "open_ai_api" || b === "anthropic_api") && options.saving[b])) return w("Kontrol ediliyor…", "Checking…");
    switch (s.type) {
      case "ready": return w("Hazır", "Ready") + " · " + s.data;
      case "api_ready": return w("Hazır", "Ready");
      case "not_installed": return w("Kurulu değil", "Not installed");
      case "not_signed_in": return w("Oturum kapalı. Terminalde çalıştır", "Signed out. Run in a terminal") + " · " + (b === "codex" ? "codex login" : "claude auth login");
      case "too_old": return w("Sürüm eski. Güncelle.", "Version too old. Update it.");
      case "error": return w(...failures[s.failure]);
      default: return w(...failures[s.type]);
    }
  }
  return <section className="grid min-w-0 gap-3 text-sm">
    <h3 className="font-semibold">{w("Sohbet", "Chat")}</h3>
    <p>{w("Soruların ve asistanın okuduğu proje verileri seçtiğin sağlayıcıya gönderilir.",
      "Your questions and the project data the assistant reads go to your chosen provider.")}</p>
    <p>{w("Kurulu programlar aboneliğini kullanır. API ile her mesaj ücretlidir. Eski mesajlar tekrar gönderildiği için uzun sohbetler daha pahalıdır.",
      "Installed programs use your plan. APIs bill each message. Longer chats cost more because earlier messages are sent again.")}</p>
    {backends.map(b => <div key={b} className="grid min-w-0 gap-2 rounded-xl border p-3">
      <div><strong>{names[b]}</strong> · <span role="status">{describe(b)}</span></div>
      {b !== "codex" && b !== "claude" && <KeyEditor b={b} options={options}/>}
    </div>)}
  </section>;
}
