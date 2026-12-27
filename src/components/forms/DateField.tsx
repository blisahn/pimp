import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, X } from "lucide-react";
import { dateText } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

const locale = "tr-TR";
const monthLabel = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" });
const dayLabel = new Intl.DateTimeFormat(locale, { dateStyle: "full", timeZone: "UTC" });
const weekdayLabel = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" });
const shortWeekday = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });

function calendarDate(year: number, month: number, day: number) {
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  return date;
}

function parseDate(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  return calendarDate(year!, month! - 1, day!);
}

function addDays(date: Date, days: number) {
  return calendarDate(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days);
}

function addMonths(date: Date, months: number) {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + months;
  const lastDay = calendarDate(year, month + 1, 0).getUTCDate();
  return calendarDate(year, month, Math.min(lastDay, date.getUTCDate()));
}

const mondayIndex = (date: Date) => (date.getUTCDay() + 6) % 7;
const weekdays = Array.from({ length: 7 }, (_, index) => calendarDate(2027, 0, 4 + index));
const minDate = calendarDate(1, 0, 1);
const maxDate = calendarDate(9999, 11, 31);
const dayOffsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

interface DateFieldProps {
  label: string;
  name: string;
  value: string;
  today: string;
  onChange: (value: string) => void;
  required?: boolean;
  error?: string;
}

export function DateField({ label, name, value, today, onChange, required, error }: DateFieldProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(() => parseDate(value || today));
  const trigger = useRef<HTMLButtonElement>(null);
  const activeDay = useRef<HTMLButtonElement>(null);
  const focusDay = useRef(false);

  useLayoutEffect(() => {
    if (focusDay.current) {
      activeDay.current?.focus();
      focusDay.current = false;
    }
  }, [active]);

  function onDayKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    let next: Date;
    switch (event.key) {
      case "Home": next = addDays(active, -mondayIndex(active)); break;
      case "End": next = addDays(active, 6 - mondayIndex(active)); break;
      case "PageUp": next = addMonths(active, event.shiftKey ? -12 : -1); break;
      case "PageDown": next = addMonths(active, event.shiftKey ? 12 : 1); break;
      default:
        if (!Object.hasOwn(dayOffsets, event.key)) return;
        next = addDays(active, dayOffsets[event.key]!);
    }
    event.preventDefault();
    focusDay.current = true;
    setActive(next < minDate ? new Date(minDate) : next > maxDate ? new Date(maxDate) : next);
  }

  const year = active.getUTCFullYear();
  const month = active.getUTCMonth();
  const first = calendarDate(year, month, 1);
  const offset = mondayIndex(first);
  const rows = Math.ceil((offset + calendarDate(year, month + 1, 0).getUTCDate()) / 7);

  return <div className="grid min-w-0 gap-1.5">
    <label id={id + "-label"} htmlFor={id}>{label}</label>
    <input type="hidden" name={name} value={value}/>
    <div className="flex gap-1">
      <Popover open={open} onOpenChange={next => {
        if (next) setActive(parseDate(value || today));
        setOpen(next);
      }}>
        <PopoverTrigger asChild>
          <Button id={id} ref={trigger} type="button" variant="outline" className="h-[38px] min-w-0 flex-1 justify-start"
            aria-labelledby={id + "-label " + id + "-value"} aria-invalid={error ? true : undefined}
            aria-describedby={error ? id + "-error" : undefined}>
            <CalendarDays aria-hidden="true"/>
            <span id={id + "-value"}>{value ? dateText(value) : "Tarih seç"}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" aria-label={label + " takvimi"}
          onOpenAutoFocus={event => {
            event.preventDefault();
            activeDay.current?.focus();
          }}>
          <div className="flex items-center justify-between">
            <Button type="button" variant="ghost" size="icon" aria-label="Önceki ay"
              disabled={year === 1 && month === 0} onClick={() => setActive(addMonths(active, -1))}>
              <ChevronLeft aria-hidden="true"/>
            </Button>
            <span id={id + "-month"} aria-live="polite" className="font-medium">{monthLabel.format(active)}</span>
            <Button type="button" variant="ghost" size="icon" aria-label="Sonraki ay"
              disabled={year === 9999 && month === 11} onClick={() => setActive(addMonths(active, 1))}>
              <ChevronRight aria-hidden="true"/>
            </Button>
          </div>
          <table role="grid" aria-labelledby={id + "-month"} className="w-full table-fixed text-center">
            <thead><tr>{weekdays.map(day => <th key={day.getUTCDay()} scope="col"
              aria-label={weekdayLabel.format(day)} className="pb-1 text-xs font-medium">
              {shortWeekday.format(day)}
            </th>)}</tr></thead>
            <tbody>{Array.from({ length: rows }, (_, row) => <tr key={row}>
              {weekdays.map((_, column) => {
                const date = addDays(first, row * 7 + column - offset);
                if (date.getUTCMonth() !== month) return <td key={column} role="gridcell"/>;
                const iso = date.toISOString().slice(0, 10);
                const focused = date.getTime() === active.getTime();
                const selected = iso === value;
                return <td key={column} role="gridcell" aria-selected={selected}>
                  <Button type="button" size="icon" variant={selected ? "default" : "ghost"}
                    ref={focused ? activeDay : undefined} tabIndex={focused ? 0 : -1}
                    aria-label={dayLabel.format(date)} aria-current={iso === today ? "date" : undefined}
                    onKeyDown={onDayKeyDown} onClick={() => {
                      onChange(iso);
                      setOpen(false);
                    }}>
                    {date.getUTCDate()}
                  </Button>
                </td>;
              })}
            </tr>)}</tbody>
          </table>
        </PopoverContent>
      </Popover>
      {!required && value && <Button type="button" variant="ghost" size="icon-lg" aria-label={label + " alanını temizle"}
        onClick={() => {
          onChange("");
          trigger.current?.focus();
        }}><X aria-hidden="true"/></Button>}
    </div>
    {error && <small id={id + "-error"} role="alert" className="text-destructive">{error}</small>}
  </div>;
}
