/**
 * RTV-83 — the morning summary email, English or Arabic. Pure; no I/O.
 *
 * Content: store names, the judged day, received sales against the usual and what is out of pattern.
 * No cashier, customer or sale. Figures are printed as read: trailing zeros past two places are
 * dropped, nothing is rounded or added up.
 */
import type { StoreDay, UnusualFinding } from "@data-pulse-2/db";

export type BriefingLocale = "en" | "ar";

export interface BriefingEmail {
  readonly to: string;
  readonly subject: string;
  readonly textBody: string;
  readonly htmlBody: string;
  readonly tags: Readonly<Record<string, string>>;
}

export interface BriefingContent {
  readonly to: string;
  readonly locale: BriefingLocale;
  readonly tenantName: string;
  /** The reader's local date, `YYYY-MM-DD`. */
  readonly date: string;
  readonly days: readonly StoreDay[];
  /** The Console origin, or null when none is configured (never in production). */
  readonly consoleUrl: string | null;
}

/** Stores written out; the rest are counted. Stores with something unusual come first. */
const BRIEFING_STORES_MAX = 20;

interface Words {
  readonly subject: (date: string) => string;
  readonly lead: (tenant: string) => string;
  readonly store: (name: string, day: string) => string;
  readonly sales: (total: string, usual: string | null) => string;
  readonly noSales: string;
  readonly kinds: Readonly<Record<UnusualFinding["kind"], (value: string, usual: string) => string>>;
  readonly notJudged: string;
  readonly incomplete: string;
  readonly more: (n: number) => string;
  readonly received: string;
  readonly open: string;
  readonly off: string;
}

const EN: Words = {
  subject: (date) => `Retail Tower: your morning summary, ${date}`,
  lead: (tenant) => `${tenant}: the last full day, store by store.`,
  store: (name, day) => `${name} (${day})`,
  sales: (total, usual) => (usual === null ? `Sales: ${total}.` : `Sales: ${total}. Usual for this weekday: ${usual}.`),
  noSales: "No sales received.",
  kinds: {
    sales_below: (value, usual) => `Unusual: sales far below this weekday, ${value} against ${usual}.`,
    sales_above: (value, usual) => `Unusual: sales far above this weekday, ${value} against ${usual}.`,
    reversals_above: (value, usual) => `Unusual: more voids and returns than usual, ${value} against ${usual}.`,
  },
  notJudged: "Not enough past weeks to say what is usual.",
  incomplete: "A till has not reported since that day ended, so sales may be missing.",
  more: (n) => `${n} more stores are on the Today page.`,
  received: "These figures cover what had reached Retail Tower when this was prepared.",
  open: "Open Today",
  off: "You get this because you turned it on. You can turn it off on the Today page.",
};

const AR: Words = {
  subject: (date) => `Retail Tower: ملخص الصباح، ${date}`,
  lead: (tenant) => `${tenant}: آخر يوم كامل، لكل فرع.`,
  store: (name, day) => `${name} (${day})`,
  sales: (total, usual) =>
    usual === null ? `المبيعات: ${total}.` : `المبيعات: ${total}. المعتاد لهذا اليوم من الأسبوع: ${usual}.`,
  noSales: "لم تصل أي مبيعات.",
  kinds: {
    sales_below: (value, usual) => `غير معتاد: مبيعات أقل بكثير من هذا اليوم من الأسبوع، ${value} مقابل ${usual}.`,
    sales_above: (value, usual) => `غير معتاد: مبيعات أعلى بكثير من هذا اليوم من الأسبوع، ${value} مقابل ${usual}.`,
    reversals_above: (value, usual) => `غير معتاد: إلغاءات ومرتجعات أكثر من المعتاد، ${value} مقابل ${usual}.`,
  },
  notJudged: "لا توجد أسابيع سابقة كافية لمعرفة المعتاد.",
  incomplete: "هناك نقطة بيع لم ترسل بياناتها منذ انتهاء ذلك اليوم، وقد تكون بعض المبيعات ناقصة.",
  more: (n) => `باقي الفروع (${n}) في صفحة اليوم.`,
  received: "الأرقام تشمل ما وصل إلى Retail Tower وقت إعداد الملخص.",
  open: "افتح صفحة اليوم",
  off: "تصلك هذه الرسالة لأنك فعّلتها. يمكنك إيقافها من صفحة اليوم.",
};

const WORDS: Readonly<Record<BriefingLocale, Words>> = { en: EN, ar: AR };

/** `"20.5000"` → `"20.50"`, `"20.1250"` → `"20.125"`. */
function money(amount: string, currency: string): string {
  return `${amount.replace(/(\.\d\d\d*?)0+$/, "$1")} ${currency}`;
}

function figure(value: string, currency: string | null): string {
  return currency === null ? value : money(value, currency);
}

function storeLines(words: Words, day: StoreDay): string[] {
  const sales = day.sales.map((s) =>
    words.sales(money(s.total, s.currencyCode), s.usual === null ? null : money(s.usual, s.currencyCode)),
  );
  return [
    ...(sales.length > 0 ? sales : [words.noSales]),
    ...day.findings.map((f) => words.kinds[f.kind](figure(f.value, f.currencyCode), figure(f.usual, f.currencyCode))),
    ...(day.judged ? [] : [words.notJudged]),
    ...(day.mayBeIncomplete ? [words.incomplete] : []),
  ];
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function renderMorningBriefingEmail(content: BriefingContent): BriefingEmail {
  const words = WORDS[content.locale];
  const ordered = [...content.days].sort((a, b) => Number(b.findings.length > 0) - Number(a.findings.length > 0));
  const shown = ordered.slice(0, BRIEFING_STORES_MAX);
  const more = ordered.length - shown.length;
  const blocks = shown.map((day) => ({
    title: words.store(day.storeName, day.businessDate),
    lines: storeLines(words, day),
  }));
  const tail = [...(more > 0 ? [words.more(more)] : []), words.received, words.off];
  const link = content.consoleUrl;

  const text = [
    words.lead(content.tenantName),
    ...blocks.map((b) => [b.title, ...b.lines].join("\n")),
    ...(link === null ? [] : [`${words.open}: ${link}`]),
    tail.join("\n"),
  ].join("\n\n");

  const p = (line: string): string => `<p>${escapeHtml(line)}</p>`;
  const html = [
    `<div dir="${content.locale === "ar" ? "rtl" : "ltr"}" lang="${content.locale}">`,
    p(words.lead(content.tenantName)),
    ...blocks.map((b) => `<h3>${escapeHtml(b.title)}</h3>${b.lines.map(p).join("")}`),
    ...(link === null ? [] : [`<p><a href="${escapeHtml(link)}">${escapeHtml(words.open)}</a></p>`]),
    ...tail.map(p),
    "</div>",
  ].join("");

  return {
    to: content.to,
    subject: words.subject(content.date),
    textBody: text,
    htmlBody: html,
    tags: { template_id: "briefing.morning", locale: content.locale },
  };
}
