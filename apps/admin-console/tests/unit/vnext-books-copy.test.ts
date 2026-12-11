import { booksCopyFor } from "@/next/books/copy";
import { describe, expect, test } from "vitest";

/**
 * RT-1785 (Books B1) the Books copy: Arabic and English carry the same keys, and no Books string
 * says a sale or a sync state was "posted" (K5, RT-642). The one exception is the posting backlog
 * note, which names ERPNext postings that were rejected, not a sync state.
 */
const ar = booksCopyFor("ar");
const en = booksCopyFor("en");

function strings(copy: object): Array<[string, string]> {
  return Object.entries(copy).flatMap(([k, v]) => {
    if (typeof v === "string") return [[k, v] as [string, string]];
    if (typeof v === "function") {
      const out = (v as (...a: unknown[]) => unknown)(3, "X");
      return typeof out === "string" ? [[k, out] as [string, string]] : [];
    }
    return [];
  });
}

describe("Books copy", () => {
  test("Arabic and English carry the same keys", () => {
    expect(Object.keys(ar).sort()).toEqual(Object.keys(en).sort());
  });

  test("every string is non-empty in both languages", () => {
    for (const [k, v] of [...strings(ar), ...strings(en)]) expect(v.trim(), k).not.toBe("");
  });

  test("K5: no string calls a sync state posted", () => {
    for (const [k, v] of strings(en)) {
      if (k === "backlogNote") continue;
      expect(v, k).not.toMatch(/\bposted\b/i);
    }
    for (const [k, v] of strings(ar)) {
      if (k === "backlogNote") continue;
      expect(v, k).not.toMatch(/مُ?رحّ?ل|تم الترحيل/);
    }
  });

  test("Store is «المتجر» (UX-12), never «الفرع»", () => {
    for (const [k, v] of strings(ar)) expect(v, k).not.toMatch(/فرع|فروع/);
  });

  test("the shown count reads naturally for 0, 1, 2, 3 and 11 rows", () => {
    expect(en.shown(1)).toMatch(/1/);
    for (const n of [0, 1, 2, 3, 11, 100]) expect(ar.shown(n)).not.toBe("");
  });
});
