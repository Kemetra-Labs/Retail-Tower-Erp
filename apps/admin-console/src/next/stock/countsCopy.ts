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
  storeSub: (store: string) => string;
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
  notUndone: string;
  keep: string;
  cutTaken: string;
  submitted: string;
  cancelled: string;
  reviewTitle: string;
  reviewBody: string;
  openClassic: string;
  recordedNote: string;
}

const en: CountsCopy = {
  ...panelCopyFor("en"),
  backToCounts: "Counts",
  backToStore: "This store's count sessions",
  storeSub: (store) => `Count sessions of ${store}.`,
  notAvailableTitle: "Not available",
  notAvailableBody: "This store or count session is not in your scope, or does not exist.",
  noAccessTitle: "Count sessions are not available",
  noAccessBody: "Your role does not include the stock count screens.",
  chosen: (n) => `Chosen products (${n})`,
  remove: (name) => `Remove ${name}`,
  moreResults: "More products match. Narrow the search to find the one you need.",
  noteHint: (max) => `Up to ${max} characters.`,
  optional: "optional",
  products: (n) => (n === 1 ? "1 product" : `${n} products`),
  cutConfirmTitle: "Take the Count Cut?",
  cutConfirmBody: (store, n) =>
    `${store}, ${n === 1 ? "1 product" : `${n} products`}: the expected quantities are frozen at this moment. This cannot be undone. Until approval the session can still be cancelled.`,
  submitConfirmTitle: "Submit this count for review?",
  submitConfirmBody: (store, n) =>
    `${store}, ${n === 1 ? "1 product" : `${n} products`}: counting stops and the variances appear for review. This cannot be undone. A reviewer can still send chosen products back for a recount.`,
  cancelBody: (store, n) =>
    `${store}, ${n === 1 ? "1 product" : `${n} products`}. This cannot be undone.`,
  notUndone: "This cannot be undone.",
  keep: "Keep the session",
  cutTaken: "Count Cut taken.",
  submitted: "Submitted for review.",
  cancelled: "Count session cancelled.",
  reviewTitle: "Review and approval",
  reviewBody:
    "Variances, recounts, approval and late findings are on the current console for now. Its page for this session opens below.",
  openClassic: "Open on the current console",
  recordedNote: "This list keeps only what you recorded on this page since it opened.",
};

const ar: CountsCopy = {
  ...panelCopyFor("ar"),
  backToCounts: "الجرد",
  backToStore: "جلسات جرد هذا الفرع",
  storeSub: (store) => `جلسات جرد ${store}.`,
  notAvailableTitle: "غير متاح",
  notAvailableBody: "هذا الفرع أو جلسة الجرد خارج نطاقك، أو غير موجود.",
  noAccessTitle: "جلسات الجرد غير متاحة",
  noAccessBody: "دورك لا يشمل شاشات جرد المخزون.",
  chosen: (n) => `المنتجات المختارة (${n})`,
  remove: (name) => `إزالة ${name}`,
  moreResults: "توجد منتجات أخرى مطابقة. ضيّق البحث لتجد المنتج المطلوب.",
  noteHint: (max) => `حتى ${max} حرف.`,
  optional: "اختياري",
  products: (n) => (n === 1 ? "منتج واحد" : `${n} منتجات`),
  cutConfirmTitle: "قطع الجرد الآن؟",
  cutConfirmBody: (store, n) =>
    `${store}، ${n === 1 ? "منتج واحد" : `${n} منتجات`}: تُثبَّت الكميات المتوقعة في هذه اللحظة. لا يمكن التراجع عن ذلك. يمكن إلغاء الجلسة حتى الاعتماد.`,
  submitConfirmTitle: "إرسال هذا الجرد للمراجعة؟",
  submitConfirmBody: (store, n) =>
    `${store}، ${n === 1 ? "منتج واحد" : `${n} منتجات`}: يتوقف العدّ وتظهر الفروقات للمراجعة. لا يمكن التراجع عن ذلك. يستطيع المراجع إعادة منتجات مختارة لإعادة العدّ.`,
  cancelBody: (store, n) =>
    `${store}، ${n === 1 ? "منتج واحد" : `${n} منتجات`}. لا يمكن التراجع عن ذلك.`,
  notUndone: "لا يمكن التراجع عن ذلك.",
  keep: "إبقاء الجلسة",
  cutTaken: "تم قطع الجرد.",
  submitted: "أُرسل الجرد للمراجعة.",
  cancelled: "أُلغيت جلسة الجرد.",
  reviewTitle: "المراجعة والاعتماد",
  reviewBody:
    "الفروقات وإعادة العدّ والاعتماد والنتائج المتأخرة موجودة في الواجهة الحالية حاليًا. صفحتها لهذه الجلسة تُفتح من الرابط أدناه.",
  openClassic: "افتح في الواجهة الحالية",
  recordedNote: "تعرض هذه القائمة ما سجّلته في هذه الصفحة منذ فتحها فقط.",
};

const COPY: Record<Locale, CountsCopy> = { ar, en };

export function useCountsCopy(): CountsCopy {
  return COPY[useLocale()];
}
