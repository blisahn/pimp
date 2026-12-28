import { memo, type ReactNode } from "react";
import Markdown from "react-markdown";
import gfm from "remark-gfm";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Check, CircleX, LoaderCircle } from "lucide-react";
import { notifyError } from "@/lib/i18n/notifications";
import { useI18n } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import type { ChatMessage } from "@/lib/chat";
import { failures, names, notices, stepLabel, useWords } from "./words";

function address(url: string) {
  try {
    const parsed = new URL(url);
    return ["https:", "http:", "mailto:"].includes(parsed.protocol) ? parsed.href : "";
  } catch { return ""; }
}

function Link({ href, children }: { href?: string; children?: ReactNode }) {
  if (!href) return <>{children}</>;
  return <a href={href} title={href} onClick={e => {
    e.preventDefault();
    openUrl(href).catch(() => notifyError(t => t.linkFailed));
  }} onAuxClick={e => e.preventDefault()}>{children}<bdi>{href}</bdi></a>;
}

export const AnswerText = memo(function AnswerText({ text }: { text: string }) {
  return <div className="chat-answer">
    <Markdown remarkPlugins={[gfm]} skipHtml urlTransform={address} components={{ a: Link }}
      allowedElements={["p", "br", "strong", "em", "del", "code", "pre", "ul", "ol", "li", "a", "blockquote",
        "hr", "h1", "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody", "tr", "td", "th"]}>{text}</Markdown>
  </div>;
});

export function Answer({ item, active, retry, configure }: {
  item: ChatMessage; active: boolean; retry?: () => void; configure: () => void;
}) {
  const w = useWords();
  const { t } = useI18n();
  const { error } = item;
  const settings = error && ["missing", "not_signed_in", "key_rejected", "invalid_key", "no_key", "keyring_unavailable"].includes(error);
  return <>
    {item.steps.map(({ tool, state }, i) => {
      const failed = state === "failed" || (!active && state === "running");
      return <small key={i} className="flex items-center gap-2">
        {failed ? <CircleX size={16} className="text-destructive"/> : state === "running"
          ? <LoaderCircle size={16} className="motion-safe:animate-spin"/> : <Check size={16}/>}
        {w(...stepLabel(tool, failed ? "failed" : state))}
      </small>;
    })}
    {item.notices.map((notice, i) => <small key={i}>{w(...notices[notice])}</small>)}
    {active ? <p className="whitespace-pre-wrap">{item.text}</p> : <AnswerText text={item.text}/>}
    {error && <div className="flex flex-wrap items-center gap-2">
      <p role="alert">{w(...failures[error])}</p>
      {settings && <Button variant="outline" size="sm" onClick={configure}>{t.settings}</Button>}
      {retry && <Button variant="outline" size="sm" onClick={retry}>{t.retry}</Button>}
    </div>}
    {item.backend && <small>{names[item.backend]}{item.model && " · " + item.model}</small>}
  </>;
}
