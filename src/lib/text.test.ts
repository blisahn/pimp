import { expect, test } from "vitest";
import { matcher } from "./text";

test.each([
  ["inter", "InterMaths"], ["INTER", "intermaths"], ["istanbul", "İstanbul"], ["ISPARTA", "ısparta"],
  ["ısparta", "Isparta"], ["turkce", "Türkçe belge"], ["ölçüm", "OLCUM"], [" ", "her şey"],
])("%s finds %s", (query, text) => expect(matcher(query)(text)).toBe(true));

test("unrelated text does not match", () => expect(matcher("inter")("Intro")).toBe(false));
