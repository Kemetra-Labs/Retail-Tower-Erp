import { type Locale, useLocale } from "@/i18n";
import { type PanelCopy, panelCopyFor } from "../panel/copy";

/**
 * RT-1753 (W1) the words of the VNext count pages that the classic catalog does not already hold.
 * Every label, state, refusal and error the classic count screens show comes from the shared
 * catalog (`counts.*`), so both consoles say the same thing; this copy adds only the confirms, the
 * page links and the saved notes. Latin digits in both languages. Native Arabic review is RT-1727.
 */
export interface CountsCopy extends PanelCopy {
  backToCounts: string;
  backToStore: string;
  notAvailableTitle: string;
  notAvailableBody: string;
  noAccessTitle: string;
  noAccessBody: string;
  chosen: (n: number) => string;
  remove: (name: string) => string;
  moreResults: string;
  noteHint: (max: number) => string;
  optional: string;
  products: (n: number) => string;
  cutConfirmTitle: string;
  cutConfirmBody: (store: string, n: number) => string;
  submitConfirmTitle: string;
  submitConfirmBody: (store: string, n: number) => string;
  cancelBody: (store: string, n: number) => string;
  keep: string;
  cutTaken: string;
  submitted: string;
  cancelled: string;
  reviewTitle: string;
  reviewBody: string;
  openClassic: string;
  recordedNote: string;
  findLabel: string;
  findMatches: string;
  findNotInCount: string;
  findFailed: string;
  findPicked: (name: string) => string;
  approveConfirmTitle: string;
  approveConfirmBody: (store: string, lines: number, reviewed: number) => string;
  approved: string;
  recountTitle: string;
  recountBody: (store: string, n: number) => string;
  recountSent: string;
  recountFailed: string;
  /** The catalog's zero forms: English plural rules never select `zero`, so they are kept here. */
  allReviewed: string;
  recountNone: string;
}

const AR_PLURAL = new Intl.PluralRules("ar");

/**
 * An Arabic counted noun by the plural rules: one and two have their own words; 3 to 10 (and 103
 * to 110 …) take the plural; 11 to 99 (and 111 to 199 …) the singular accusative; 100, 101, 102 …
 * the singular genitive.
 */
function arCounted(
  n: number,
  w: Readonly<{ one: string; two: string; few: string; many: string; other: string }>,
): string {
  const form = n === 1 || n === 2 ? (n === 1 ? "one" : "two") : AR_PLURAL.select(n);
  if (form === "one") return w.one;
  if (form === "two") return w.two;
  if (form === "few") return `${n} ${w.few}`;
  if (form === "many") return `${n} ${w.many}`;
  return `${n} ${w.other}`;
}

/** Arabic count of products. */
function arProducts(n: number): string {
  return arCounted(n, {
    one: "منتج واحد",
    two: "منتجان",
    few: "منتجات",
    many: "منتجًا",
    other: "منتج",
  });
}

/** Arabic count of lines, the same way. */
function arLines(n: number): string {
  return arCounted(n, { one: "سطر واحد", two: "سطران", few: "أسطر", many: "سطرًا", other: "سطر" });
}

/** English count of products. */
function enProducts(n: number): string {
  return n === 1 ? "1 product" : `${n} products`;
}

function enLines(n: number): string {
  return n === 1 ? "1 line" : `${n} lines`;
}

const en: CountsCopy = {
  ...panelCopyFor("en"),
  backToCounts: "Counts",
  backToStore: "This store's count sessions",
  notAvailableTitle: "Not available",
  notAvailableBody: "This store or count session is not in your scope, or does not exist.",
  noAccessTitle: "Count sessions are not available",
  noAccessBody: "Your role does not include the stock count screens.",
  chosen: (n) => `Chosen products (${n})`,
  remove: (name) => `Remove ${name}`,
  moreResults: "More products match. Narrow the search to find the one you need.",
  noteHint: (max) => `Up to ${max} characters.`,
  optional: "optional",
  products: (n) => enProducts(n),
  cutConfirmTitle: "Take the Count Cut?",
  cutConfirmBody: (store, n) =>
    `${store}, ${enProducts(n)}: the expected quantities are frozen at this moment, and counting starts after it. The store can keep selling. This cannot be undone. Until approval the session can still be cancelled.`,
  submitConfirmTitle: "Submit this count for review?",
  submitConfirmBody: (store, n) =>
    `${store}, ${enProducts(n)}: counting stops and the variances appear for review. This cannot be undone. A reviewer can still send chosen products back for a recount.`,
  cancelBody: (store, n) => `${store}, ${enProducts(n)}. This cannot be undone.`,
  keep: "Keep the session",
  cutTaken: "Count Cut taken.",
  submitted: "Submitted for review.",
  cancelled: "Count session cancelled.",
  reviewTitle: "Late findings and posting",
  reviewBody:
    "Late findings and the ERP posting status are on the classic console for now. Open this session there:",
  openClassic: "Open on the classic console",
  recordedNote: "This list keeps only what you recorded on this page since it opened.",
  findLabel: "Find a product: name, SKU, or scan its barcode",
  findMatches: "Products in this count that match",
  findNotInCount:
    "No product in this count matches. Only the products chosen when the count opened can be recorded.",
  findFailed: "The search failed. Choose the product from the list, or search again.",
  findPicked: (name) => `Chosen: ${name}`,
  approveConfirmTitle: "Approve this count?",
  approveConfirmBody: (store, lines, reviewed) =>
    `${store}, ${enLines(lines)}${reviewed > 0 ? `, ${reviewed} flagged ${reviewed === 1 ? "line" : "lines"} reviewed` : ""}: the variances go on to posting. This cannot be undone. Lines that cannot post are left out.`,
  approved: "Count approved.",
  recountTitle: "Send products back for a recount",
  recountBody: (store, n) =>
    `${store}, ${enProducts(n)}: these go back to counting and the session returns to capture.`,
  recountSent: "Sent back for a recount.",
  recountFailed: "The recount was not sent",
  allReviewed: "Every flagged line is reviewed. You can approve.",
  recountNone: "Send back for a recount",
};

const ar: CountsCopy = {
  ...panelCopyFor("ar"),
  backToCounts: "الجرد",
  backToStore: "جلسات جرد هذا المتجر",
  notAvailableTitle: "غير متاح",
  notAvailableBody: "هذا المتجر أو جلسة الجرد خارج نطاقك، أو غير موجود.",
  noAccessTitle: "جلسات الجرد غير متاحة",
  noAccessBody: "دورك لا يشمل شاشات جرد المخزون.",
  chosen: (n) => `المنتجات المختارة (${n})`,
  remove: (name) => `إزالة ${name}`,
  moreResults: "توجد منتجات أخرى مطابقة. ضيّق البحث لتجد المنتج المطلوب.",
  noteHint: (max) => `حتى ${max} حرف.`,
  optional: "اختياري",
  products: (n) => arProducts(n),
  cutConfirmTitle: "قطع الجرد الآن؟",
  cutConfirmBody: (store, n) =>
    `${store}، ${arProducts(n)}: تُثبَّت الكميات المتوقعة في هذه اللحظة، ويبدأ العدّ بعدها. يمكن للمتجر الاستمرار في البيع. لا يمكن التراجع عن ذلك. يمكن إلغاء الجلسة حتى الاعتماد.`,
  submitConfirmTitle: "إرسال هذا الجرد للمراجعة؟",
  submitConfirmBody: (store, n) =>
    `${store}، ${arProducts(n)}: يتوقف العدّ وتظهر الفروقات للمراجعة. لا يمكن التراجع عن ذلك. يستطيع المراجع إعادة منتجات مختارة لإعادة العدّ.`,
  cancelBody: (store, n) => `${store}، ${arProducts(n)}. لا يمكن التراجع عن ذلك.`,
  keep: "إبقاء الجلسة",
  cutTaken: "تم قطع الجرد.",
  submitted: "أُرسل الجرد للمراجعة.",
  cancelled: "أُلغيت جلسة الجرد.",
  reviewTitle: "النتائج المتأخرة والترحيل",
  reviewBody:
    "النتائج المتأخرة وحالة الترحيل إلى نظام الحسابات ما زالت في الواجهة الكلاسيكية. افتح هذه الجلسة هناك:",
  openClassic: "افتح في الواجهة الكلاسيكية",
  recordedNote: "تعرض هذه القائمة ما سجّلته في هذه الصفحة منذ فتحها فقط.",
  findLabel: "ابحث عن منتج: بالاسم أو رمز الصنف، أو امسح الباركود ضوئيًا",
  findMatches: "منتجات مطابقة في هذا الجرد",
  findNotInCount:
    "لا يطابق البحث أي منتج في هذا الجرد. تُسجَّل فقط المنتجات التي اختيرت عند فتح الجرد.",
  findFailed: "تعذّر البحث. اختر المنتج من القائمة أو ابحث مرة أخرى.",
  findPicked: (name) => `تم اختيار: ${name}`,
  approveConfirmTitle: "اعتماد هذا الجرد؟",
  approveConfirmBody: (store, lines, reviewed) =>
    `${store}، ${arLines(lines)}${reviewed > 0 ? `، ورُوجع ${arLines(reviewed)} من السطور المنبَّه عليها` : ""}: تنتقل الفروقات إلى الترحيل. لا يمكن التراجع عن ذلك. السطور التي لا تُرحَّل تُستبعد.`,
  approved: "اعتُمد الجرد.",
  recountTitle: "إعادة منتجات لإعادة العدّ",
  recountBody: (store, n) =>
    `${store}، ${arProducts(n)}: تعود للعدّ وترجع الجلسة إلى مرحلة التسجيل.`,
  recountSent: "أُعيدت المنتجات لإعادة العدّ.",
  recountFailed: "لم تُرسل إعادة العدّ",
  allReviewed: "كل السطور المنبَّه عليها روجعت. يمكنك الاعتماد.",
  recountNone: "إرسال للعدّ مجددًا",
};

const COPY: Record<Locale, CountsCopy> = { ar, en };

export function useCountsCopy(): CountsCopy {
  return COPY[useLocale()];
}
