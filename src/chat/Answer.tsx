import { memo, useEffect, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import gfm from "remark-gfm";
import { openExternal } from "@/lib/openExternal";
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
    openExternal(href).catch(() => notifyError(t => t.linkFailed));
  }} onAuxClick={e => e.preventDefault()}>{children}<bdi>{href}</bdi></a>;
}

const Block = memo(function Block({ text }: { text: string }) {
  return <Markdown remarkPlugins={[gfm]} skipHtml urlTransform={address} components={{ a: Link }}
      allowedElements={["p", "br", "strong", "em", "del", "code", "pre", "ul", "ol", "li", "a", "blockquote",
        "hr", "h1", "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody", "tr", "td", "th"]}>{text}</Markdown>;
});

// Only the trailing block changes as tokens arrive. Blank lines inside fences
// belong to the code, and loose list items must stay in the same list.
function blocks(text: string) {
  const result: string[] = [];
  let fence = "";
  let start = 0;
  const list = /^ {0,3}(?:[-+*]|\d+[.)])\s/;
  for (const match of text.matchAll(/^ {0,3}(`{3,}|~{3,})[^\n]*|\n(?:[ \t]*\n)+/gm)) {
    const marker = match[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence) && match[0].trim() === marker) fence = "";
    } else if (!fence) {
      const next = match.index + match[0].length;
      const part = text.slice(start, match.index);
      if (list.test(part) && (list.test(text.slice(next)) || /^  /.test(text.slice(next)))) continue;
      result.push(part);
      start = next;
    }
  }
  const tail = text.slice(start);
  result.push(fence ? tail : preview(tail));
  return result;
}

// Complete only the preview, never the stored Markdown.
function preview(tail: string) {
  if (/`{3}|~{3}/.test(tail)) return tail;
  const header = /^\|([^\n]+)\|[ \t]*(?:\n[ |:-]*)?$/.exec(tail);
  if (header) return header[0].split("\n")[0] + "\n|" + "---|".repeat(header[1]!.split("|").length);
  const label = tail.replace(/\[([^\]\n]+)\]\([^()\n]*$/, "$1");
  return (label.match(/\*\*/g)?.length ?? 0) % 2 ? label + "**" : label;
}

export const AnswerText = memo(function AnswerText({ text, note = false, streaming = false }: {
  text: string; note?: boolean; streaming?: boolean;
}) {
  if (!text.trim()) return null;
  const parts = streaming ? blocks(text) : [text];
  return <div className={note ? "chat-answer chat-note" : "chat-answer"}>
    {parts.map((part, i) => <Block key={i} text={part}/>)}
  </div>;
});

export function Activity({ text, busy = false }: { text: string; busy?: boolean }) {
  const w = useWords();
  const [writing, setWriting] = useState(false);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!text) return;
    setWriting(true);
    const pause = setTimeout(() => setWriting(false), 800);
    return () => clearTimeout(pause);
  }, [text]);
  useEffect(() => {
    setSeconds(0);
    if (busy) {
      setWriting(false);
      return;
    }
    const start = Date.now();
    const tick = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(tick);
  }, [text, busy]);
  if (busy) return null;
  return <small className="chat-active">{writing ? w("Yazıyor…", "Writing…") : w("Düşünüyor…", "Thinking…")}
    {!writing && seconds >= 3 && ` ${seconds} ${w("sn", "s")}`}</small>;
}

function Timeline({ item, active }: { item: ChatMessage; active: boolean }) {
  const w = useWords();
  const { text, notes } = item;
  const steps = item.steps.filter(s => !/^(mcp__pimp__)?(ask_user|propose_memory)$/.test(s.tool));
  const cuts = new Set([0, text.length]);
  for (const note of notes) {
    cuts.add(note.from);
    cuts.add(note.to ?? text.length);
  }
  for (const step of steps) cuts.add(step.at);
  const positions = [...cuts].sort((a, b) => a - b);
  const ranges = positions.map((from, i) => ({
    from, value: text.slice(from, positions[i + 1]),
    note: notes.find(n => n.from <= from && from < (n.to ?? text.length)),
  }));
  const promote = !active && !ranges.some(r => !r.note && r.value.trim())
    ? ranges.findLast(r => r.value.trim())?.note : undefined;
  const rows: ReactNode[] = [];
  let index = 0;
  for (const { from, value, note } of ranges) {
    while (steps[index]?.at === from) {
      const { tool, state } = steps[index]!;
      const failed = state === "failed" || (!active && state === "running");
      const running = !failed && state === "running";
      rows.push(<small key={index++} className={`chat-step flex items-center gap-2${running ? " chat-active" : ""}`}>
        {failed ? <CircleX size={16} className="text-destructive"/> : running
          ? <LoaderCircle size={16}/> : <Check className={active ? "chat-check" : ""} size={16}/>}
        {w(...stepLabel(tool, failed ? "failed" : state))}
      </small>);
    }
    if (value) rows.push(<AnswerText key={"text"+from} text={value} note={!!note && note !== promote} streaming={active}/>);
  }
  return <>{rows}</>;
}

export function Answer({ item, active, retry, configure }: {
  item: ChatMessage; active: boolean; retry?: () => void; configure: () => void;
}) {
  const w = useWords();
  const { t } = useI18n();
  const { error } = item;
  const earlierFiles = error === "file_rejected" && item.notices.includes("earlier_files_rejected");
  const settings = error && ["missing", "not_signed_in", "key_rejected", "invalid_key", "no_key", "keyring_unavailable"].includes(error);
  return <>
    {item.notices.filter(notice => !earlierFiles || notice !== "earlier_files_rejected")
      .map((notice, i) => <small key={i}>{w(...notices[notice])}</small>)}
    <Timeline item={item} active={active}/>
    {error && <div className="flex flex-wrap items-center gap-2">
      <p role="alert">{w(...(earlierFiles ? notices.earlier_files_rejected : failures[error]))}</p>
      {settings && <Button variant="outline" size="sm" onClick={configure}>{t.settings}</Button>}
      {retry && <Button variant="outline" size="sm" onClick={retry}>{t.retry}</Button>}
    </div>}
    {active && <Activity text={item.text} busy={item.steps.some(s => s.state === "running")}/>}
    {!active && item.backend && <small>{names[item.backend]}{item.model && " · " + item.model}</small>}
  </>;
}
