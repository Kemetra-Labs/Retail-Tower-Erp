/**
 * RT-239 (VNext A2) / RT-242 — cashier-facing scan and add notices. Arabic only.
 * Every string is verbatim from the freeze package message catalog (15 §5) or
 * existing app copy, except `SALE_FROZEN_MESSAGE`, which is marked as proposed
 * copy pending owner approval.
 */
import type { CartRefusalReason } from '../../shared/cart/refusal';

/** The kinds of field that must never receive a scan. */
export type RefuseKind = 'amount' | 'pin' | 'reference' | 'transfer';

/** M-S5 — a scan reached a money, PIN or card-reference field. */
export const SCAN_REFUSED_MESSAGE: Readonly<Record<RefuseKind, string>> = {
  amount: 'لا يُقبل المسح في حقل المبلغ. أدخل المبلغ بالأرقام.',
  pin: 'لا يُقبل المسح في حقل الرقم السري. أدخل الرقم السري بالأرقام.',
  reference: 'لا يُقبل المسح في حقل المرجع. اكتب المرجع من إيصال جهاز البطاقات.',
  // RTV-170 — the reference of a wallet or InstaPay payment.
  transfer: 'لا يُقبل المسح في حقل رقم العملية. اكتب آخر 6 خانات من رقم العملية.',
};

/**
 * M-S1 (paused, dialog) — the scan-owner status while a modal is open. RT-445
 * (OD-15) reuses it as the refusal of a scan while the parked list or the
 * resume review is open: no new copy.
 */
export const SCAN_PAUSED_DIALOG_STATUS = 'المسح متوقف — نافذة مفتوحة';

/** M-S6 — a scan arrived while a dialog was open. */
export const SCAN_DIALOG_OPEN_MESSAGE = 'أغلق النافذة أولاً ثم امسح الصنف.';

/** M-S1 (unavailable) — no screen is currently accepting scans. */
export const SCAN_UNAVAILABLE_MESSAGE = 'المسح غير متاح';

/** M-S7 — a scan on a completed sale. */
export const SCAN_SALE_COMPLETE_MESSAGE = 'هذا البيع مكتمل. اضغط «بيع جديد» ثم امسح الصنف.';

/** Unicode first-strong isolate: the code reads left to right inside Arabic copy. */
function isolateLtr(value: string): string {
  return `⁨${value}⁩`;
}

/** M-S3 — a scanned barcode that is not in the catalogue (inactive products included). */
export function scanNotFoundMessage(code: string): string {
  return `الباركود ${isolateLtr(code)} غير موجود في الكتالوج. امسح مرة أخرى أو ابحث بالاسم.`;
}

/**
 * RT-242 — the remaining scan and add outcomes. Existing app copy, Arabic only
 * (UX-12): the ambiguous and catalogue-unavailable texts are the ones the
 * search results already show; the add failure is the Arabic half of the
 * retired confirm dialog's error.
 */
export const SCAN_AMBIGUOUS_MESSAGE = 'تطابق أكثر من صنف مع الباركود.';
export const SCAN_CATALOGUE_UNAVAILABLE_MESSAGE = 'الكتالوج غير متاح حاليًا.';
export const SALE_ADD_FAILED_MESSAGE = 'تعذّرت الإضافة — حاول مرة أخرى';

/**
 * RT-242 — a scan or pick on a cart already handed to payment (not yet paid).
 * Proposed copy, pending owner approval: the catalogue (15 §5) has no row for it.
 */
export const SALE_FROZEN_MESSAGE = 'السلة مُسلّمة للدفع؛ لا تُضاف إليها أصناف.';

/**
 * RT-855 (D1 QtyRefused, OD-28-7; owner-approved copy, RT-853) — a quantity
 * change on a line that holds a manual discount: a stepper press, or a scan
 * that would merge into it (main refuses both `line_discounted`).
 */
export const SALE_LINE_DISCOUNTED_MESSAGE =
  'لا يمكن تغيير كمية صنف عليه خصم. أزل الخصم أولًا ثم غيّر الكمية.';

/**
 * RT-1052 (owner-approved copy, 2026-11-03, RT-1052 comment 15260) — a new item
 * on a sale that already holds `MAX_SALE_LINES` (30) lines (main refuses
 * `line_limit`). A re-scan of an item already in the sale still
 * merges (RTV-20: unless its price has changed since).
 */
export const SALE_LINE_LIMIT_MESSAGE =
  'وصلت للحد الأقصى: 30 صنف في البيعة الواحدة. أنهِ البيعة وابدأ بيعة جديدة.';

/**
 * RTV-20 (spec 043 §7.3, §8.2) — why the price list stops an add, a quantity change or a payment.
 * Proposed copy, pending owner approval.
 */
const PRICE_REFUSAL_MESSAGE: Partial<Record<CartRefusalReason, string>> = {
  no_price: 'لا يوجد سعر ساري لهذا الصنف الآن، ولا يمكن بيعه.',
  pricing_out_of_date:
    'الأسعار على هذا الجهاز تحتاج إلى تحديث. تأكد من الاتصال بالإنترنت ثم حاول مرة أخرى.',
  price_changed:
    'لا تُضاف كمية إلى هذا السطر لأن سعره تم تحديثه. امسح الصنف مرة أخرى لإضافة كمية أخرى.',
  line_unsellable: 'في السلة صنف «بدون سعر». احذفه لإكمال الدفع.',
};

/** At payment: main holds a cart that changed meanwhile. Proposed copy, pending owner approval. */
export const CART_CHANGED_MESSAGE = 'تغيّرت السلة. راجعها ثم حاول مرة أخرى.';

/** The notice for a refusal about prices; null for any other refusal. */
export function priceRefusalMessage(reason: CartRefusalReason): string | null {
  return PRICE_REFUSAL_MESSAGE[reason] ?? null;
}

/** RTV-20 — in place of a price, for a product with none in effect. */
export const NO_PRICE_LABEL = 'بدون سعر';
