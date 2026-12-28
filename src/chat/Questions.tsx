import { useId, useRef, useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import type { Question } from "@/lib/chat";
import { useWords } from "./words";

export type Answers = { choices: string[]; other: string }[];

function answered(title: string, answer: string) {
  return title.replace(/\r\n?|\u2028|\u2029/g, "\n").replace(/^/gm, "> ") + "\n" + answer;
}

export function Questions({ questions, latest, send, initial, remember }: {
  initial?: Answers; remember?: (answers: Answers) => void;
  questions: Question[]; latest: boolean; send?: (text: string) => void;
}) {
  const w = useWords();
  const id = useId();
  // Arrow keys also select a radio button, and looking through the options must not send.
  const pointed = useRef(false);
  const [answers, setAnswers] = useState(() => initial ?? questions.map(() => ({ choices: [] as string[], other: "" })));
  if (!latest) return <ul className="grid gap-1 text-sm text-muted-foreground">
    {questions.map(({ title }, i) => <li key={i}>{title}</li>)}
  </ul>;

  const values = answers.map(a => [...a.choices, a.other.trim()].filter(Boolean).join(", "));
  const complete = values.every(Boolean);
  const other = w("Başka bir şey yaz", "Write something else");
  return <form className="chat-questions grid min-w-0 gap-4 rounded-xl border p-3"
    onPointerDown={() => { pointed.current = true; }} onKeyDown={() => { pointed.current = false; }} onSubmit={e => {
    e.preventDefault();
    if (complete) send?.(questions.map((q, i) => answered(q.title, values[i]!)).join("\n\n"));
  }}>
    {questions.map(({ title, options, multiple }, i) => {
      const answer = answers[i]!;
      function update(choices: string[], other: string) {
        const next = answers.map((a, index) => index === i ? { choices, other } : a);
        setAnswers(next);
        remember?.(next);
      }
      return <fieldset key={i} disabled={!send} className="min-w-0">
        <legend className="mb-2 font-medium">{title}</legend>
        <div className="flex flex-wrap gap-1.5">
          {options.map(option => {
            const checked = answer.choices.includes(option);
            return <label key={option} className={buttonVariants({
              variant: checked ? "default" : "outline",
              className: "h-auto min-h-8 max-w-full cursor-pointer py-1 whitespace-normal focus-within:ring-2 focus-within:ring-ring",
            })}>
              <input type={multiple ? "checkbox" : "radio"} name={id + i} checked={checked}
                className="shrink-0 accent-current" onChange={() => {
                  if (multiple) update(checked ? answer.choices.filter(c => c !== option) : [...answer.choices, option], answer.other);
                  else {
                    update([option], "");
                    if (questions.length === 1 && pointed.current) send?.(answered(title, option));
                  }
                }}/>
              {option}
            </label>;
          })}
        </div>
        <input className="mt-2 h-8 w-full rounded-lg border bg-background px-2 text-sm" aria-label={other}
          placeholder={other} value={answer.other} onChange={e => update(multiple ? answer.choices : [], e.target.value)}/>
      </fieldset>;
    })}
    <div className="flex justify-end gap-2">
      <Button type="button" variant="ghost" disabled={!send}
        onClick={() => send?.(w("Soruları atla. Onay gerektiren işlemleri yapmadan devam et.", "Skip the questions and continue without doing anything that required approval."))}>
        {w("Atla", "Skip")}
      </Button>
      <Button type="submit" disabled={!send || !complete}>{w("Gönder", "Send")}</Button>
    </div>
  </form>;
}
