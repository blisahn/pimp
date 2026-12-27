import { en } from "./en";
import { tr, type Messages } from "./tr";

const messages = { tr, en };
export type Language = keyof typeof messages;

export function getMessages(language: Language): Messages {
  return messages[language];
}

export function currentMessages(): Messages {
  return getMessages(document.documentElement.lang === "en" ? "en" : "tr");
}
