import type { ManagerApprovalRefusalReason } from '../../../shared/operator/manager-approval';
import { pluralAr } from '../../../shared/formatters/arabic-plural';
import type {
  RecoveryOutsidePayments,
  RecoveryRefusalReason,
} from '../../../shared/operator/recovery';

/**
 * RT-441 (RT-116 §5) — manager recovery copy. Arabic, one message per outcome;
 * never an amount in a refusal, never another operator's identifier.
 */
export const RECOVERY_COPY = Object.freeze({
  title: 'المبيعات المعلقة',
  link: 'المبيعات المعلقة',
  recoveryMode: 'دخلت لإنهاء دفع معلّق على هذه الطرفية. لا يمكن البيع حتى يُكمَل الدفع أو يُلغى.',
  loading: 'جارٍ التحميل…',
  stuckTitle: 'دفع معلّق',
  noneStuck: 'لا يوجد دفع معلّق على هذه الطرفية.',
  heldTitle: 'مبيعات محفوظة',
  noneHeld: 'لا توجد مبيعات محفوظة.',
  owner: 'الموظف',
  someoneElse: 'موظف آخر',
  // RT-837: the signed-in manager's own held sale.
  you: 'أنت',
  // RT-1190: the stuck payment's start time (a ledger row label).
  startedAt: 'بدأ الدفع',
  lines: 'عدد الأصناف',
  total: 'الإجمالي',
  cash: 'نقدي مدفوع',
  card: 'بطاقة مدفوعة',
  voucher: 'قسيمة مستخدمة',
  remaining: 'المتبقي',
  draft: 'مسودة',
  handedOff: 'في الدفع',
  // RT-471 OD-2: the term is «معلّق» everywhere.
  parked: 'معلّقة',
  complete: 'إكمال البيع',
  cancelPayment: 'إلغاء الدفع',
  cancelSale: 'إلغاء البيع',
  // RT-846 (Addendum A3/A4): shown instead of «إلغاء البيع» when no manager PIN is set.
  cancelSaleNoPin:
    'لا يمكن إلغاء المبيعات المحفوظة لأنه لا يوجد رقم سري مدير على هذه الطرفية. سجّله من شاشة الوردية.',
  cashReceived: 'النقدية المستلمة للمتبقي',
  confirmCash: 'أرجعتُ النقدية المدفوعة للعميل',
  confirmCard: 'ألغيتُ دفع البطاقة على جهاز البطاقة',
  // RTV-116: sales with a card charge the till could not record, set aside by the till.
  setAsideTitle: 'بطاقة غير مسجّلة',
  setAsideLead:
    'ربما خصم جهاز البطاقات هذه المبالغ ولم تُسجَّل في البيع. راجع جهاز البطاقات قبل إغلاق أي بيع.',
  setAsideAt: 'عُلّق',
  uncertainCard: 'بطاقة غير مسجّلة',
  closeSale: 'إغلاق البيع',
  closeSaleBody:
    'يُلغى البيع كله ولا يعود للدفع. إذا كان الخصم قائمًا فألغِه على جهاز البطاقات أولًا.',
  confirmUncertainCard: 'راجعتُ جهاز البطاقات: أُلغي الخصم أو لم يحدث',
  ownSetAside: 'هذا بيعك: سجّل البطاقة من «المبيعات المعلّقة»، أو يغلقه مدير آخر.',
  closedSale: 'أُغلق البيع. لم يُسجَّل أي مبلغ بطاقة.',
  approvalTitle: 'تأكيد المدير',
  approvalBody: 'أدخل رقمك السري لتأكيد هذا الإجراء.',
  pinLabel: 'الرقم السري',
  approve: 'تأكيد',
  back: 'رجوع',
  noPin: 'لا يوجد لك رقم سري مدير مفعّل على هذه الطرفية. سجّله من شاشة الوردية، ثم عُد.',
  completed: 'اكتمل البيع.',
  change: 'الباقي للعميل',
  cancelledPayment: 'أُلغي الدفع وسُجّل الإرجاع.',
  cancelledSale: 'أُلغي البيع المحفوظ.',
  unavailable: 'تعذّر تنفيذ الإجراء. حاول مرة أخرى.',
  // RT-1563 — a manager cancels several PARKED sales with one confirmation.
  selectAllParked: 'تحديد كل المبيعات المعلّقة',
  selectedLabel: 'المحدد',
  selectRow: 'تحديد البيع المعلّق',
  cancelSelected: 'إلغاء المحدد',
  cancelParkedTitle: 'إلغاء المبيعات المعلّقة المحددة',
  cannotUndo: 'لا يمكن التراجع عن الإلغاء.',
  // Dense metadata, noun-first (UX-12): a count follows the colon.
  excludedLabel: 'مبيعات لن تُلغى لأنها لم تعد معلّقة أو تغيّرت',
  skippedLabel: 'لم تُلغَ لأنها تغيّرت أو لم تعد معلّقة',
  // Every selected sale had changed since the snapshot: nothing was cancelled. These say only what is
  // known; the list is re-read, but no message claims it was refreshed before that read has finished.
  batchNoneCancelled: 'لم يُلغَ أي بيع: تغيّرت المبيعات المحددة أو لم تعد معلّقة.',
  batchNoneEligible: 'لا توجد مبيعات معلّقة قابلة للإلغاء الجماعي الآن.',
});

/** What a sale's outside money is called, and what the manager confirms before it is ended. */
interface RecoveryOutsideCopy {
  readonly paid: string;
  readonly uncertain: string;
  readonly confirmRecorded: string;
  readonly confirmUncertain: string;
  readonly closeBody: string;
  readonly closed: string;
  readonly own: string;
}

const CARD_OUTSIDE: RecoveryOutsideCopy = {
  paid: RECOVERY_COPY.card,
  uncertain: RECOVERY_COPY.uncertainCard,
  confirmRecorded: RECOVERY_COPY.confirmCard,
  confirmUncertain: RECOVERY_COPY.confirmUncertainCard,
  closeBody: RECOVERY_COPY.closeSaleBody,
  closed: RECOVERY_COPY.closedSale,
  own: RECOVERY_COPY.ownSetAside,
};

const TRANSFER_OUTSIDE: RecoveryOutsideCopy = {
  paid: 'تحويل مدفوع',
  uncertain: 'تحويل غير مسجّل',
  confirmRecorded: 'أعدتُ المبلغ المحوَّل إلى العميل',
  confirmUncertain: 'راجعتُ حساب المتجر: أُعيد المبلغ إلى العميل أو لم يصل',
  closeBody: 'يُلغى البيع كله ولا يعود للدفع. إذا وصل المبلغ المحوَّل فأعده إلى العميل أولًا.',
  closed: 'أُغلق البيع. لم يُسجَّل أي مبلغ محوَّل.',
  own: 'هذا بيعك: سجّل المبلغ من «المبيعات المعلّقة»، أو يغلقه مدير آخر.',
};

const MIXED_OUTSIDE: RecoveryOutsideCopy = {
  paid: 'بطاقة وتحويل، مدفوع',
  uncertain: 'بطاقة أو تحويل، غير مسجّل',
  confirmRecorded: 'ألغيتُ دفع البطاقة على جهاز البطاقة، وأعدتُ المبلغ المحوَّل إلى العميل',
  confirmUncertain:
    'راجعتُ جهاز البطاقات وحساب المتجر: أُلغي الخصم وأُعيد المبلغ المحوَّل، أو لم يحدثا',
  closeBody:
    'يُلغى البيع كله ولا يعود للدفع. ألغِ أي خصم قائم على جهاز البطاقات، وأعد أي مبلغ محوَّل إلى العميل أولًا.',
  closed: 'أُغلق البيع. لم يُسجَّل المبلغ المعلّق.',
  own: TRANSFER_OUTSIDE.own,
};

/** RTV-170 — a wallet or InstaPay payment is given back; only a card is voided on its machine. */
export function recoveryOutsideCopy(
  payments: RecoveryOutsidePayments | undefined,
): RecoveryOutsideCopy {
  if (payments === undefined || payments.methods.length === 0) return CARD_OUTSIDE;
  return payments.with_card ? MIXED_OUTSIDE : TRANSFER_OUTSIDE;
}

/** The set-aside panel's title and lead: the card ones unless a transfer is in the list. */
export const SET_ASIDE_OUTSIDE = Object.freeze({
  title: 'مبالغ غير مسجّلة',
  lead: 'ربما دفع العملاء هذه المبالغ ولم تُسجَّل في البيع. راجع جهاز البطاقات وحساب المتجر قبل إغلاق أي بيع.',
});

/** «سيُلغى …»: what the confirmation will do, a full sentence per plural category (UX-12). */
export function batchWillCancel(count: number): string {
  return pluralAr(count, {
    one: 'سيُلغى بيع معلّق واحد.',
    two: 'سيُلغى بيعان معلّقان.',
    few: 'سيُلغى {n} مبيعات معلّقة.',
    many: 'سيُلغى {n} بيعًا معلّقًا.',
    other: 'سيُلغى {n} بيع معلّق.',
  });
}

/** What was cancelled: only what main reports it cancelled (UX-12.12, proof before celebration). */
export function batchCancelled(count: number): string {
  return pluralAr(count, {
    one: 'أُلغي بيع معلّق واحد.',
    two: 'أُلغي بيعان معلّقان.',
    few: 'أُلغيت {n} مبيعات معلّقة.',
    many: 'أُلغي {n} بيعًا معلّقًا.',
    other: 'أُلغي {n} بيع معلّق.',
  });
}

const REFUSALS: Readonly<Record<RecoveryRefusalReason | ManagerApprovalRefusalReason, string>> = {
  no_session: 'سجّل الدخول للمتابعة.',
  session_locked: 'الجهاز مقفل.',
  role_mismatch: 'هذه الشاشة للمدير فقط.',
  invalid_input: 'البيانات غير صحيحة.',
  not_found: 'لم يعد هذا البيع معلّقًا. حدّث القائمة.',
  // RT-837: it covers an unknown, spent, expired or mismatched approval, so it names none of them.
  approval_invalid: 'التأكيد غير صالح لهذا الإجراء. أكّد مرة أخرى.',
  approval_stale: 'تغيّر البيع منذ التأكيد. حدّث القائمة وأكّد مرة أخرى.',
  approval_unavailable: 'الرقم السري غير صحيح أو غير مفعّل.',
  // RT-1326: three wrong approver PINs on this request.
  approval_attempts_exhausted:
    'أُدخل رقم سري خاطئ ثلاث مرات لهذا الطلب. انتظر خمس دقائق ثم اطلب الموافقة من جديد.',
  not_applicable: 'لا يحتاج هذا الإجراء إلى تأكيد.',
  confirmation_required: 'أكّد إرجاع المبلغ أولًا.',
  cash_insufficient: 'النقدية أقل من المتبقي.',
  payment_refused: 'رفض نظام الدفع الإجراء. أكّد مرة أخرى.',
  recovery_unavailable: 'تعذّر تنفيذ الإجراء. حاول مرة أخرى.',
};

export function recoveryRefusalMessage(reason: string): string {
  return (REFUSALS as Record<string, string | undefined>)[reason] ?? RECOVERY_COPY.unavailable;
}
