/**
 * RT-1695 — the lost-demand description screen (`pii-screen.ts`, decision record RT-1646 §4). Pure, no I/O.
 * Non-ASCII inputs are built from escapes so the test source holds no Arabic or bidi character.
 */
import { charCount, DESCRIPTION_MAX_CHARS, screenDescription } from "../../../src/catalog/lost-demand/pii-screen";

/** Arabic-Indic digits U+0660..U+0669 for a Western digit string. */
const arabicIndic = (digits: string): string =>
  [...digits].map((d) => String.fromCodePoint(0x0660 + Number(d))).join("");
/** Extended Arabic-Indic (Persian) digits U+06F0..U+06F9. */
const extendedArabicIndic = (digits: string): string =>
  [...digits].map((d) => String.fromCodePoint(0x06f0 + Number(d))).join("");

const MADAM = "\u0645\u062f\u0627\u0645";
const USTADH = "\u0623\u0633\u062a\u0627\u0630";
const AL_SAYYID = "\u0627\u0644\u0633\u064a\u062f";
const NAME = "\u0623\u062d\u0645\u062f";
const PANADOL = "\u0628\u0627\u0646\u0627\u062f\u0648\u0644 500";

describe("lost-demand description screen (RT-1695, record §4)", () => {
  it.each([
    ["a plain product description", "blue umbrella, large"],
    ["an Arabic description with a short number", PANADOL],
    ["six digits in a row", "size 123456"],
    ["six Arabic-Indic digits", `code ${arabicIndic("123456")}`],
    ["a lone honorific word with nothing after it", "Mr"],
    ["exactly 60 characters", "a".repeat(DESCRIPTION_MAX_CHARS)],
  ])("accepts %s", (_label, raw) => {
    expect(screenDescription(raw).ok).toBe(true);
  });

  it("returns the normalised value: NFC, trimmed, inner white space collapsed", () => {
    const decomposed = "cafe\u0301   au  lait ";
    const verdict = screenDescription(`  ${decomposed}`);
    expect(verdict).toEqual({ ok: true, value: "caf\u00e9 au lait" });
  });

  it.each([
    ["seven Western digits", "call 0123456"],
    ["a phone number split by spaces", "010 1234 5678"],
    ["a phone number split by dashes and dots", "010-12.34-567"],
    ["seven Arabic-Indic digits", arabicIndic("0123456")],
    ["seven Extended Arabic-Indic digits", extendedArabicIndic("0123456")],
    ["mixed digit systems across separators", `01 ${arabicIndic("234")}-${extendedArabicIndic("567")}`],
    ["a 14-digit national id", arabicIndic("29801011234567")],
  ])("refuses %s as digit_run", (_label, raw) => {
    expect(screenDescription(raw)).toEqual({ ok: false, rule: "digit_run" });
  });

  it.each([
    ["an at sign", "mail me a@b"],
    ["a full-width at sign", "x\uff20y"],
    ["http", "see HTTP link"],
    ["www.", "go to WWW.example"],
    ["a plus followed by a digit", "+20 shop"],
    ["a plus, a space and an Arabic-Indic digit", `+ ${arabicIndic("2")} shop`],
  ])("refuses %s as contact_marker", (_label, raw) => {
    expect(screenDescription(raw)).toEqual({ ok: false, rule: "contact_marker" });
  });

  it.each([
    ["Mr + name", "Mr Smith"],
    ["Mrs. + name", "mrs. jones"],
    ["Arabic madam + name", `${MADAM} ${NAME}`],
    ["Arabic ustadh + name inside a sentence", `item for ${USTADH} ${NAME}`],
    ["Arabic al-sayyid + name", `${AL_SAYYID} ${NAME}`],
  ])("refuses %s as honorific_name", (_label, raw) => {
    expect(screenDescription(raw)).toEqual({ ok: false, rule: "honorific_name" });
  });

  it("refuses more than 60 characters, counted in code points after normalisation", () => {
    expect(screenDescription("a".repeat(DESCRIPTION_MAX_CHARS + 1))).toEqual({ ok: false, rule: "too_long" });
    // 60 astral characters are 120 UTF-16 units but 60 characters: accepted.
    expect(screenDescription(String.fromCodePoint(0x1f600).repeat(DESCRIPTION_MAX_CHARS)).ok).toBe(true);
    // Surrounding white space is trimmed before counting.
    expect(screenDescription(`   ${"b".repeat(DESCRIPTION_MAX_CHARS)}   `).ok).toBe(true);
  });

  it.each([
    ["a tab", "milk\tpowder"],
    ["a line break", "milk\npowder"],
    ["NUL", `milk${String.fromCodePoint(0)}`],
    ["a C1 control", `milk${String.fromCodePoint(0x85)}`],
    ["a right-to-left override", `milk${String.fromCodePoint(0x202e)}`],
    ["a first-strong isolate", `milk${String.fromCodePoint(0x2068)}`],
  ])("refuses %s as control_char (checked before normalisation)", (_label, raw) => {
    expect(screenDescription(raw)).toEqual({ ok: false, rule: "control_char" });
  });

  it("a refusal carries the rule only, never the value", () => {
    const verdict = screenDescription("call 01012345678");
    expect(JSON.stringify(verdict)).not.toContain("0101");
  });

  it("charCount counts code points, as Postgres length() does", () => {
    expect(charCount("ab")).toBe(2);
    expect(charCount(String.fromCodePoint(0x1f600))).toBe(1);
  });
});
