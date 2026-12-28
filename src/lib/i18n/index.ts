import { useSettings } from "@/lib/settings";
import { getMessages } from "./messages";

function formatters(locale: string) {
  function display(formatter: Intl.DateTimeFormat, date: Date, raw: string | Date) {
    return Number.isNaN(date.getTime()) ? String(raw) : formatter.format(date);
  }

  function format(options: Intl.DateTimeFormatOptions) {
    const formatter = new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" });
    return (value: string | Date) => display(formatter,
      typeof value === "string" ? new Date(value.slice(0, 10) + "T00:00:00Z") : value,
      value,
    );
  }

  const timeFormatter = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

  return {
    date: format({ day: "numeric", month: "short", year: "numeric" }),
    dayMonth: format({ day: "numeric", month: "short" }),
    month: format({ month: "long", year: "numeric" }),
    fullDate: format({ dateStyle: "full" }),
    weekday: format({ weekday: "long" }),
    shortWeekday: format({ weekday: "short" }),
    time: (value: string | Date) => display(timeFormatter, typeof value === "string" ? new Date(value) : value, value),
    fileSize: (bytes: number) => {
      const large = bytes >= 1_000_000;
      return new Intl.NumberFormat(locale, {
        style: "unit",
        unit: large ? "megabyte" : "kilobyte",
        maximumFractionDigits: 1,
      }).format(bytes / (large ? 1_000_000 : 1000));
    },
  };
}

const dates = { tr: formatters("tr-TR"), en: formatters("en-GB") };

export function useI18n() {
  const { settings: { language } } = useSettings();
  return { t: getMessages(language), dates: dates[language] };
}
