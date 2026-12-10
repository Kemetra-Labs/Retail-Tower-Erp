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
}

/** Arabic count of products: one, two (dual), 3 to 10 (plural), 11 and up (singular accusative). */
function arProducts(n: number): string {
  if (n === 1) return "منتج واحد";
  if (n === 2) return "منتجان";
  return n >= 3 && n <= 10 ? `${n} منتجات` : `${n} منتجًا`;
}

/** English count of products. */
function enProducts(n: number): string {
  return n === 1 ? "1 product" : `${n} products`;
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
    `${store}, ${enProducts(n)}: the expected quantities are frozen at this moment. This cannot be undone. Until approval the session can still be cancelled.`,
  submitConfirmTitle: "Submit this count for review?",
  submitConfirmBody: (store, n) =>
    `${store}, ${enProducts(n)}: counting stops and the variances appear for review. This cannot be undone. A reviewer can still send chosen products back for a recount.`,
  cancelBody: (store, n) => `${store}, ${enProducts(n)}. This cannot be undone.`,
  keep: "Keep the session",
  cutTaken: "Count Cut taken.",
  submitted: "Submitted for review.",
  cancelled: "Count session cancelled.",
  reviewTitle: "Review and approval",
  reviewBody:
    "Variances, recounts, approval and late findings are on the current console for now. Open this session there:",
  openClassic: "Open on the current console",
  recordedNote: "This list keeps only what you recorded on this page since it opened.",
  findLabel: "Find a product: name, SKU, or scan its barcode",
  findMatches: "Products in this count that match",
  findNotInCount:
    "No product in this count matches. Only the products chosen when the count opened can be recorded.",
  findFailed: "The search failed. Choose the product from the list, or search again.",
  findPicked: (name) => `Chosen: ${name}`,
};

const ar: CountsCopy = {
  ...panelCopyFor("ar"),
  backToCounts: "الجرد",
  backToStore: "جلسات جرد هذا الفرع",
  notAvailableTitle: "غير متاح",
  notAvailableBody: "هذا الفرع أو جلسة الجرد خارج نطاقك، أو غير موجود.",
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
    `${store}، ${arProducts(n)}: تُثبَّت الكميات المتوقعة في هذه اللحظة. لا يمكن التراجع عن ذلك. يمكن إلغاء الجلسة حتى الاعتماد.`,
  submitConfirmTitle: "إرسال هذا الجرد للمراجعة؟",
  submitConfirmBody: (store, n) =>
    `${store}، ${arProducts(n)}: يتوقف العدّ وتظهر الفروقات للمراجعة. لا يمكن التراجع عن ذلك. يستطيع المراجع إعادة منتجات مختارة لإعادة العدّ.`,
  cancelBody: (store, n) => `${store}، ${arProducts(n)}. لا يمكن التراجع عن ذلك.`,
  keep: "إبقاء الجلسة",
  cutTaken: "تم قطع الجرد.",
  submitted: "أُرسل الجرد للمراجعة.",
  cancelled: "أُلغيت جلسة الجرد.",
  reviewTitle: "المراجعة والاعتماد",
  reviewBody:
    "الفروقات وإعادة العدّ والاعتماد والنتائج المتأخرة موجودة في الواجهة الحالية حاليًا. افتح هذه الجلسة هناك:",
  openClassic: "افتح في الواجهة الحالية",
  recordedNote: "تعرض هذه القائمة ما سجّلته في هذه الصفحة منذ فتحها فقط.",
  findLabel: "ابحث عن منتج: بالاسم أو رمز الصنف، أو امسح الباركود ضوئيًا",
  findMatches: "منتجات مطابقة في هذا الجرد",
  findNotInCount:
    "لا يطابق البحث أي منتج في هذا الجرد. تُسجَّل فقط المنتجات التي اختيرت عند فتح الجرد.",
  findFailed: "تعذّر البحث. اختر المنتج من القائمة أو ابحث مرة أخرى.",
  findPicked: (name) => `تم اختيار: ${name}`,
};

const COPY: Record<Locale, CountsCopy> = { ar, en };

export function useCountsCopy(): CountsCopy {
  return COPY[useLocale()];
}
