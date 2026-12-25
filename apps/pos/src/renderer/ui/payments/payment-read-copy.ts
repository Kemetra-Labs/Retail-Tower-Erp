import type { PaymentAttemptRendererView, RefusalReason } from '../../../shared/payments/types.js';
import { SHIFT_COPY } from '../../v5/shift/shift-copy.js';
import { appliedNetMinor } from './applied-sum.js';
import { settleVoucherRefusalCopy, VOUCHER_REFUSAL_GENERIC_COPY } from './voucher-refusal-copy.js';

/**
 * RT-340 / RT-341 — the payment lines Checkout shows after main has been read
 * back, so each says no more than main has shown (I-7, UX-07).
 */

/** A settle refused for a reason a retry may clear (main still holds the attempt open). */
export const CONFIRM_RETRY_COPY = 'تعذّر إتمام عملية الدفع. يرجى المحاولة مرة أخرى.';

/**
 * RTV-102 — main has no answer about a voucher that covers the sale. It may be used, so nothing is
 * said about it; asking again is safe, and a cancel gives it back.
 */
export const VOUCHER_UNANSWERED_COPY =
  'لم يصل رد خدمة القسائم. اضغط «تأكيد الدفع» مرة أخرى، أو اضغط «إلغاء» وأعد للعميل ما دفعه.';

/** RT-340 — the attempt ended without settling (cancelled, failed or force-failed elsewhere). */
export const CONFIRM_ENDED_COPY =
  'انتهت عملية الدفع هذه دون أن تكتمل. اختر طريقة دفع للبدء من جديد.';

/** M-P26 — this session may not settle the attempt; no retry from here can succeed. */
export const CONFIRM_NOT_ALLOWED_COPY =
  'لا يمكن إتمام هذا الدفع من هذه الجلسة. اطلب من المدير مراجعته.';

/** M-P28 — main has no session (it ended); signing in again is the way on, not a manager. */
export const CONFIRM_NO_SESSION_COPY = 'انتهت الجلسة. سجّل الدخول من جديد ثم أكمل الدفع.';

/** M-P15 — money is on the attempt but its state could not be read. */
export const TENDER_READ_FAILED_COPY =
  'تم تسجيل المبلغ، لكن تعذّر تحديث حالة الدفع. لا تكرر الدفع.';

/**
 * RTV-84 — the card machine is standalone: it may have charged the customer while
 * nothing is recorded here. No line about it may read as "charge again".
 *
 * M-P31: on the card entry, beside the button that records it. A cashier may also
 * have pressed that button after the machine declined, so both ways on are named.
 */
export const CARD_UNRECORDED_COPY =
  'لم يُسجَّل مبلغ البطاقة هنا. إذا وافق الجهاز فلا تكرر الخصم، واضغط الزر مرة أخرى لتسجيله. إذا رفض فاضغط «إلغاء». إذا بقيت الرسالة فاطلب المدير.';

/** M-P32 — the same, on the method list, where only the card stays open until this is resolved. */
export const CARD_UNRECORDED_ELSEWHERE_COPY =
  'لم يُسجَّل مبلغ البطاقة هنا. لا تكرر الخصم. اختر «بطاقة» لتسجيله إذا وافق الجهاز، أو لإلغاء الدفع.';

/** M-P33 — a card apply had no clear answer and main could not be read: say so, never «تم تسجيل». */
export const CARD_READ_FAILED_COPY =
  'تعذّر التأكد من تسجيل مبلغ البطاقة. لا تكرر الخصم على الجهاز. اضغط «إعادة المحاولة» للتحقق.';

/**
 * M-P34 — what is owed is no longer what the machine charged. Recording would put an
 * amount on the sale that nobody paid, so the only way on is to void and cancel.
 */
export const CARD_UNRECORDED_AMOUNT_CHANGED_COPY =
  'لم يُسجَّل خصم سابق على البطاقة، والمبلغ المستحق تغيّر. ألغِ العملية على جهاز البطاقات، ثم اضغط «إلغاء».';

/**
 * RTV-116 — the same three lines while main holds the charge. Main refuses a cancel then, so they
 * name the two ways on: record the same charge, or set the sale aside for a manager to close.
 */
export const CARD_HELD_COPY =
  'لم يُسجَّل مبلغ البطاقة هنا. إذا وافق الجهاز فلا تكرر الخصم، واضغط الزر مرة أخرى لتسجيله. وإلا فعلّق البيع واطلب المدير.';
export const CARD_HELD_ELSEWHERE_COPY =
  'لم يُسجَّل مبلغ البطاقة هنا. لا تكرر الخصم. اختر «بطاقة» لتسجيله إذا وافق الجهاز. وإلا فعلّق البيع واطلب المدير.';
export const CARD_HELD_AMOUNT_CHANGED_COPY =
  'لم يُسجَّل خصم سابق على البطاقة، والمبلغ المستحق تغيّر. لا تكرر الخصم. علّق البيع واطلب المدير.';

/**
 * M-P38 — a cancel main refused because it holds the charge. The cancel dialog asked to void on the
 * machine first, so this never says to record it: a voided charge must not become a paid sale.
 */
export const CARD_HELD_CANCEL_REFUSED_COPY =
  'لم يُلغَ الدفع هنا. لا تكرر الخصم، ولا تسجّل مبلغًا أُلغي على الجهاز. علّق البيع واطلب المدير.';

/** M-P36 — sets the sale aside; it records and cancels nothing. */
export const SET_ASIDE_ACTION_COPY = 'تعليق البيع وخدمة العميل التالي';

/** M-P37 — main refused to set the sale aside, or its answer was lost (a repeat is safe). */
export const SET_ASIDE_FAILED_COPY =
  'تعذّر تعليق البيع. اضغط «تعليق البيع» مرة أخرى، وإن تكرر اطلب المدير.';

/** M-P35 — the session cannot act here (its own line says who can), so no step is named. */
export const CARD_UNRECORDED_BLOCKED_COPY =
  'لم يُسجَّل مبلغ البطاقة هنا. لا تكرر الخصم على الجهاز.';

/** RT-341 — main started the attempt but it could not be read; nothing is recorded on it yet. */
export const START_READ_FAILED_COPY =
  'بدأت عملية الدفع، لكن تعذّر تحديث حالتها. اضغط «إعادة المحاولة».';

const SESSION_REFUSALS: ReadonlySet<RefusalReason> = new Set([
  'no_session',
  'role_denied',
  'wrong_owner',
  'tenant_isolation',
]);

/**
 * A settle refused by main's session gate tells nothing about the attempt, and
 * `payments.read` passes the same gate, so a read-back cannot help: it would
 * only offer a retry that never succeeds.
 */
export function confirmNeedsReadBack(reason: RefusalReason | null): boolean {
  return reason === null || !SESSION_REFUSALS.has(reason);
}

/**
 * Main's read shows money still owed on the attempt (applied lines, net of change
 * as main counts them, below its subtotal: RT-1409). A sum outside the safe range
 * decides nothing, so it is not called due.
 */
export function moneyStillDue(attempt: PaymentAttemptRendererView): boolean {
  const applied = appliedNetMinor(attempt.tender_lines);
  return applied !== null && applied < attempt.envelope_subtotal_minor;
}

/**
 * The line for a settle main refused (or whose answer was lost: `null`) while
 * the attempt is still open. `tender_underpaid` gets none when the refreshed
 * projection shows money owed: it blocks the commit and gives its own reason.
 * If the read still shows the sale covered, the commit stays offered, so the
 * refusal must not be silent; a re-read may yet reconcile the two.
 */
export function confirmRefusalCopy(reason: RefusalReason | null, stillDue: boolean): string | null {
  if (reason === 'tender_underpaid') return stillDue ? null : CONFIRM_RETRY_COPY;
  if (reason === 'no_session') return CONFIRM_NO_SESSION_COPY;
  // RT-1331: V-A refused the redeem. Say which voucher problem it was; a retry cannot help.
  const voucherCopy = settleVoucherRefusalCopy(reason);
  if (voucherCopy !== null) return voucherCopy;
  // RTV-102: main answers this only about a voucher. With money due it was taken off the sale.
  if (reason === 'dependency_unavailable') {
    return stillDue ? VOUCHER_REFUSAL_GENERIC_COPY : VOUCHER_UNANSWERED_COPY;
  }
  // RT-998: a retry cannot help until a shift is open, so it is not the retry line.
  if (reason === 'shift_not_open') return SHIFT_COPY.settleNeedsShift;
  if (reason !== null && SESSION_REFUSALS.has(reason)) return CONFIRM_NOT_ALLOWED_COPY;
  return CONFIRM_RETRY_COPY;
}

/**
 * RT-1331 — the line for an attempt that ended (read back from main) after the settle was
 * refused. Established by the read-back: the attempt did not settle. When V-A refused the
 * redeem, the cashier is first told which voucher problem it was, so the ended line is not
 * the only thing they see; any other reason keeps the existing ended line.
 */
export function confirmEndedCopy(reason: RefusalReason | null): string {
  const voucherCopy = settleVoucherRefusalCopy(reason);
  return voucherCopy === null ? CONFIRM_ENDED_COPY : `${voucherCopy} ${CONFIRM_ENDED_COPY}`;
}
