import { ar } from "@/i18n/messages/ar";
import { en } from "@/i18n/messages/en";
import { orgCopyFor } from "@/next/org/copy";
import { orgWriteCopyFor } from "@/next/org/writeCopy";
import { describe, expect, test } from "vitest";

/**
 * RT-1812 (UX journey council F25, F32): no implementation notes as merchant copy on the
 * Organization pages and the Transfers intro.
 */
const IMPLEMENTATION =
  /server|\bAPI\b|endpoint|request|reads settings|stock location|stock status|الخادم|لا تقرأ|موقع تخزين|حالة مخزون/i;

describe.each(["ar", "en"] as const)("%s", (l) => {
  test("Organization overview and switch copy describe outcomes", () => {
    const o = orgCopyFor(l);
    const w = orgWriteCopyFor(l);
    for (const text of [o.overviewLead, w.switchUnmet, w.transfersOffBody, w.countsOffBody]) {
      expect(text).not.toMatch(IMPLEMENTATION);
    }
  });

  test("Transfers intro notes describe outcomes", () => {
    const m = (l === "ar" ? ar : en) as Record<string, string>;
    for (const k of [
      "transfers.note.readOnly",
      "transfers.note.inTransit",
      "transfers.note.writes",
    ]) {
      expect(m[k]).toBeTruthy();
      expect(m[k]).not.toMatch(IMPLEMENTATION);
    }
  });
});
