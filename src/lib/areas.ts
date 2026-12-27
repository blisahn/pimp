import type { Messages } from "./i18n/tr";

export function areaStages(messages: Messages, application: boolean) {
  return (application ? messages.applicationStages : messages.generalStages)
    .map((name, index) => ({ name, closed: index >= 2 }));
}
