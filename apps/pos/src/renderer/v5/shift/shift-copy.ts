import type { Role } from '../../../shared/operator/role';
import type {
  ShiftCashupRefusal,
  ShiftMovementReasonCode,
  UnresolvedReturnCounts,
} from '../../../shared/shift-cashup/types';

/**
 * RT-17 slice 4 part 3 — the shift screens' Arabic copy.
 *
 * One message per typed refusal (the closed `SHIFT_CASHUP_REFUSALS` set),
 * each saying what is true and what to do, with no interpolated input: no
 * amount, no bound, no reason token, no identifier. A reason outside the set
 * (main never sends one) falls back to the generic line.
 */
const REFUSAL_COPY: Readonly<Record<ShiftCashupRefusal, string>> = Object.freeze({
  feature_disabled: 'إدارة الوردية غير مفعّلة على هذا الجهاز.',
  no_session: 'لا توجد جلسة تشغيل صالحة على هذا الجهاز. سجّل الدخول من جديد.',
  session_locked: 'الجلسة مقفلة. افتحها ثم حاول مجددًا.',
  // RT-1004 — DRAFT pending owner approval.
  no_cashier_identity:
    'تعذّر تسجيل هذه العملية من هذه الجلسة، ولم يُسجَّل شيء. الإيداع والسحب من جلسة كاشير فقط، ويفتح المدير الوردية ويغلقها بعد تسجيل دخوله عبر الإنترنت.',
  // RT-1004 — DRAFT pending owner approval.
  not_shift_opener:
    'فتح هذه الوردية مستخدم آخر، فلا يغلقها المدير إلا بالإغلاق الإجباري. لم يُسجَّل شيء.',
  invalid_input: 'البيانات غير صالحة. راجع المبلغ والسبب والملاحظة.',
  // RT-278 S1 (OD-278-6, doc 15 M-W5): the pre-check and main's refusal. No
  // amount, no bound; never «حاول مجددًا» (the same amount can never pass).
  amount_out_of_range: 'المبلغ أكبر من الحد المسموح لهذه العملية. راجع المبلغ. لم يُسجَّل شيء.',
  shift_already_open: 'توجد وردية مفتوحة على هذا الجهاز بالفعل.',
  shift_not_open: 'لا توجد وردية مفتوحة على هذا الجهاز.',
  clock_regressed: 'ساعة الجهاز أقدم من آخر عملية وردية مسجَّلة. صحّح الوقت ثم حاول.',
  drawer_activity_pending:
    // RTV-100 (PROPOSED copy, pending owner review): an unfinished payment holding cash, too.
    'على هذا الجهاز صرف مرتجع أو بيع أو دفع لم يكتمل بعد. أكمله، أو ألغِ الدفع ورُدّ النقد للعميل، ثم حاول مجددًا. لم يُسجَّل شيء.',
  // RT-440: this line names no amount; RT-445 shows the count beside it (OD-13).
  parked_sales_present:
    'توجد مبيعات معلّقة على هذا الجهاز. استأنفها أو اطلب من المدير إلغاءها ثم أغلق الوردية.',
  pay_out_not_accepted: 'لم يُقبل السحب، ولم يُسجَّل شيء. راجع المدير.',
  variance_approval_required: 'العدّ يحتاج موافقة مدير قبل إغلاق الوردية.',
  approver_invalid: 'لم تُقبل موافقة المدير. تحقّق من اسم المدير ورقمه السري.',
  approver_locked:
    'رقم هذا المدير مقفل مؤقتًا بعد محاولات خاطئة. حاول بعد بضع دقائق أو اختر مديرًا آخر.',
  approver_is_closer: 'لا يعتمد من يغلق الوردية فرقَ عدّه بنفسه. اختر مديرًا آخر.',
  approval_stale: 'تغيّر نشاط الدرج أثناء الموافقة. عُدّ النقد من جديد ثم أعد الإغلاق.',
  not_manager: 'حفظ الرقم السري متاح لمدير أو مسؤول نظام سجّل دخوله عبر الإنترنت.',
  reauth_required:
    'انتهت مهلة التحقق. سجّل الخروج ثم سجّل الدخول من جديد، واحفظ الرقم السري خلال دقيقتين.',
  pin_too_weak: 'الرقم السري سهل التخمين (تكرار أو تسلسل أو رقم شائع). اختر رقمًا آخر.',
  current_pin_required: 'لديك رقم سري محفوظ على هذا الجهاز. أدخل الرقم الحالي لتغييره.',
  current_pin_invalid: 'الرقم السري الحالي غير صحيح.',
  current_pin_locked: 'الرقم السري الحالي مقفل مؤقتًا بعد محاولات خاطئة. حاول بعد بضع دقائق.',
  manager_not_found: 'لا يوجد رقم سري مفعّل لهذا المدير على هذا الجهاز.',
  cashup_unavailable: 'تعذّر حساب الوردية من سجلات هذا الجهاز، ولم يُسجَّل شيء. راجع الدعم.',
  unavailable: 'تعذّر تنفيذ الطلب على هذا الجهاز. حاول مرة أخرى.',
});

/** Screen titles and shared lines. */
const GENERAL_COPY = {
  title: 'الوردية',
  managerTitle: 'حالة الوردية',
  unknownRefusal: 'تعذّر تنفيذ الطلب، ولم يُسجَّل شيء.',
  bridgeMissing: 'الوردية غير متاحة في هذه النسخة من التطبيق.',
  loading: 'جارٍ تحميل حالة الوردية…',
  retry: 'إعادة المحاولة',
  refresh: 'تحديث',
  refreshFailed: 'تعذّر تحديث حالة الوردية. ما سُجّل أعلاه محفوظ.',
  cancel: 'إلغاء',
  invalidAmount: 'أدخل مبلغًا صحيحًا بخانتين عشريتين على الأكثر.',
} as const;

/**
 * The "shift required" gate (frame notice).
 *
 * RT-998 — text approved by the owner as drafted (every line below that mentions
 * cash). Main refuses a cash tender while no shift is open, so these lines say
 * what is true and what to do: no reason token, no amount, no identifier. The
 * refusal at the apply records nothing («لم يُسجَّل شيء»); the one at the settle
 * does not (the cash line is recorded, the sale is not complete).
 */
const GATE_COPY = {
  gateBanner: 'لا توجد وردية مفتوحة على هذا الجهاز. لا يُقبل الدفع النقدي قبل فتح وردية.',
  gateAction: 'فتح الوردية',
  // RT-1442 — the owner's wording (Jira RT-1442): the server closed the till's last
  // shift without a count. Shown above the usual gate line while no newer shift is open.
  managerClosed: 'أغلق مدير هذه الوردية دون عدّ.',
  manageShift: 'إدارة الوردية',
  managerLink: 'حالة الوردية',
  // Main refused a cash apply (`shift_not_open`): a cashier can open the shift.
  cashNeedsShiftCashier:
    'لا توجد وردية مفتوحة على هذا الجهاز، ولا يُقبل الدفع النقدي قبل فتحها. افتح الوردية ثم أكمل الدفع. لم يُسجَّل شيء.',
  // RT-1004 — DRAFT pending owner approval: a manager or admin opens the shift too.
  cashNeedsShiftOther:
    'لا توجد وردية مفتوحة على هذا الجهاز، ولا يُقبل الدفع النقدي قبل فتحها. افتح الوردية (بعد تسجيل دخولك عبر الإنترنت) ثم أكمل الدفع. لم يُسجَّل شيء.',
  // Main refused the settle (`shift_not_open`): the cash line is recorded, the sale is not.
  // RTV-100 (PROPOSED copy, pending owner review): the shift opens once the float leaves that
  // cash out (the opening form says so); cancelling the payment is the other way.
  settleNeedsShift:
    'لا توجد وردية مفتوحة على هذا الجهاز، فلم تكتمل الدفعة. افتح الوردية ثم أكمل الدفع، أو ألغِ الدفع ورُدّ النقد للعميل.',
} as const;

/** Opening a shift. */
const OPEN_COPY = {
  openHeading: 'فتح وردية',
  floatLabel: 'مبلغ الافتتاح في الدرج',
  openCommit: 'فتح الوردية',
  opened: 'فُتحت الوردية.',
  goToSale: 'الذهاب إلى البيع',
} as const;

/** The open shift's summary (never the expected cash). */
const OPEN_SHIFT_COPY = {
  openSince: 'وردية مفتوحة منذ',
  floatRow: 'مبلغ الافتتاح',
  payInsRow: 'إجمالي الإيداعات',
  payOutsRow: 'إجمالي السحوبات',
} as const;

/** Pay-in / pay-out. */
const MOVEMENT_COPY = {
  payIn: 'إيداع نقدي',
  payOut: 'سحب نقدي',
  amountLabel: 'المبلغ',
  reasonLabel: 'السبب',
  noteLabel: 'ملاحظة (اختياري، دون بيانات شخصية)',
  record: 'تسجيل',
  recordedIn: 'سُجّل الإيداع.',
  recordedOut: 'سُجّل السحب.',
} as const;

/**
 * RTV-100 (PROPOSED copy, pending owner review): cash held by an unfinished payment.
 * The opening form shows the amount between the two halves of its line.
 */
const HELD_CASH_COPY = {
  heldBeforeClose:
    'في الدرج نقد من دفعة لم تكتمل. أكمل الدفعة، أو ألغِها ورُدّ النقد للعميل، قبل إغلاق الوردية.',
  heldBeforeOpen: 'في الدرج نقد من دفعة لم تكتمل:',
  heldOpenHint:
    'لا تحسبه ضمن مبلغ الافتتاح. بعد فتح الوردية أكمل الدفعة، أو ألغِها ورُدّ النقد للعميل.',
  heldExcluded: 'مبلغ الافتتاح الذي أدخلته لا يشمل هذا النقد.',
} as const;

/** The blind-count close. */
const CLOSE_COPY = {
  closeHeading: 'إغلاق الوردية',
  blindHint: 'عُدّ النقد في الدرج وأدخله. لا يظهر المبلغ المتوقع قبل تسجيل العدّ.',
  countLabel: 'النقد المعدود في الدرج',
  closeCommit: 'تسجيل العدّ وإغلاق الوردية',
  closed: 'أُغلقت الوردية.',
  varianceLabel: 'فرق العدّ المعتمد',
} as const;

/** The manager approval of a variance. */
const APPROVAL_COPY = {
  approvalTitle: 'موافقة المدير',
  approvalBody: 'لا يُغلق هذا العدّ إلا بموافقة مدير مسجَّل على هذا الجهاز، برقمه السري.',
  managerLegend: 'المدير',
  pinLabel: 'الرقم السري للمدير',
  approveCommit: 'اعتماد وإغلاق',
  loadingManagers: 'جارٍ تحميل المديرين…',
  noManagers:
    'لا يوجد مدير برقم سري على هذا الجهاز. يحفظ المدير رقمه من شاشة حالة الوردية بعد تسجيل دخوله.',
} as const;

/** Manager PIN enrolment. */
const ENROL_COPY = {
  enrollHeading: 'الرقم السري للمدير على هذا الجهاز',
  enrollHint:
    'يُستخدم لاعتماد فرق العدّ عند إغلاق الوردية. احفظه خلال دقيقتين من تسجيل دخولك عبر الإنترنت.',
  newPinLabel: 'الرقم السري الجديد (6 إلى 8 أرقام)',
  confirmPinLabel: 'تأكيد الرقم السري',
  currentPinLabel: 'الرقم السري الحالي (عند التغيير فقط)',
  enrollCommit: 'حفظ الرقم السري',
  enrolled: 'حُفظ الرقم السري لهذا الجهاز.',
  pinMismatch: 'الرقمان غير متطابقين.',
  pinShape: 'الرقم السري من 6 إلى 8 أرقام.',
} as const;

/** The manager's status panel. */
const STATUS_COPY = {
  statusHeading: 'حالة الوردية على هذا الجهاز',
  noOpenShift: 'لا توجد وردية مفتوحة.',
  queueHeading: 'وقائع الوردية غير المؤكَّدة على الخادم',
  queuePending: 'بانتظار الإرسال',
  queueWaiting: 'بانتظار إعادة المحاولة',
  queueBlocked: 'متوقفة',
  queueEnvelope: 'بانتظار مسار المدير',
  // RTV-101 (PROPOSED copy): a close held until the server takes its void cash lists.
  queueServer: 'إغلاقات بانتظار تأكيد تحديث الخادم',
  strandedHeading: 'خارج إقران هذا الجهاز',
  strandedFacts: 'وقائع غير مرسلة',
  strandedShifts: 'ورديات مفتوحة',
  pendingHeading: 'نشاط درج لم يكتمل',
  pendingRefunds: 'صرف مرتجعات',
  // RT-1403 S2 (PROPOSED copy, pending owner review): a void payout started, not finished.
  pendingVoidPayouts: 'صرف نقد إلغاء بيع',
  pendingSales: 'مبيعات لم تكتمل',
  // RTV-100 (PROPOSED copy, pending owner review): a payment not finished that already took cash.
  pendingHeldPayments: 'دفع لم يكتمل وفيه نقد',
  probeHeading: 'محاولات مرفوضة في الوردية المفتوحة (منذ آخر تشغيل)',
  probePayOut: 'سحب غير مقبول',
  probeVariance: 'إغلاق بفرق دون موافقة',
  probeApprover: 'موافقة مدير غير مقبولة',
  // D3 (RT-17 10957/10958): shown when records outside this pairing exist. No
  // id, no amount and no count: it says what is true and what to do.
  strandedWarning:
    'تنبيه: على هذا الجهاز سجلات وردية من إقران سابق تعذّر إرسالها. قبل إلغاء ترخيص أي جهاز أو إعادة تعيينه، يجب إغلاق الوردية المفتوحة وتفريغ طابور المزامنة.',
} as const;

/** RTV-154 / RTV-155 — the drawer and the slips. PROPOSED copy, pending owner review. */
const PAPER_COPY = {
  drawerFault: 'لم يُفتح درج النقود. افتحه بالمفتاح. العملية مسجَّلة.',
  drawerForCount: 'افتح الدرج للعدّ',
  drawerAlreadyOpened: 'فُتح الدرج للعدّ من قبل في هذه الوردية. استخدم المفتاح.',
  slipFailed: 'تعذّرت طباعة قسيمة الوردية. العملية مسجَّلة.',
  slipReprint: 'اطبع قسيمة آخر وردية (نسخة)',
  slipSent: 'أُرسلت القسيمة إلى الطابعة.',
  slipNone: 'لا توجد وردية مغلقة على هذا الجهاز.',
} as const;

/** Every UI line of the shift screens, composed from the per-area records. */
export const SHIFT_COPY = Object.freeze({
  ...GENERAL_COPY,
  ...GATE_COPY,
  ...OPEN_COPY,
  ...OPEN_SHIFT_COPY,
  ...MOVEMENT_COPY,
  ...HELD_CASH_COPY,
  ...CLOSE_COPY,
  ...APPROVAL_COPY,
  ...ENROL_COPY,
  ...STATUS_COPY,
  ...PAPER_COPY,
});

export const MOVEMENT_REASON_LABELS: Readonly<Record<ShiftMovementReasonCode, string>> =
  Object.freeze({
    bank_drop: 'إيداع بنكي',
    float_top_up: 'تزويد الفكة',
    petty_expense: 'مصروف نثري',
    other: 'أخرى',
  });

/** The user message for a typed refusal; anything outside the closed set is generic. */
export function shiftRefusalMessage(reason: ShiftCashupRefusal): string {
  return Object.hasOwn(REFUSAL_COPY, reason) ? REFUSAL_COPY[reason] : SHIFT_COPY.unknownRefusal;
}

/**
 * RT-1498 S7 (RT-196 §3.8, OD-196-7) — the warning after a close that left returns unresolved on this
 * terminal. PROPOSED copy, pending owner review. Counts only. It says only what the POS knows (it recorded
 * no payout for them; it cannot know about cash handed over off-system, §3.8) and tells the manager to
 * withhold cash while the outcome is unresolved (RT-196 §3.8: «لا تصرف أي نقد»). It never blocks or
 * reverses the close.
 */
export function unresolvedReturnsWarning(counts: UnresolvedReturnCounts): string {
  const support =
    counts.awaitingSupport > 0 ? `، منها ${String(counts.awaitingSupport)} بانتظار الدعم` : '';
  return `لم تتأكد بعد نتيجة ${String(counts.unresolved)} من المرتجعات على هذا الجهاز${support}. لم يسجّل هذا الجهاز صرف أي نقد لها، فهي خارج النقد المتوقع. لا تصرف أي نقد لأي منها حتى تتأكد نتيجته، وراجعها في سجل المرتجعات.`;
}

/**
 * RT-1498 S7: the close succeeded but the POS could not count its unresolved returns. PROPOSED copy,
 * pending owner review: never read as "none".
 */
export const UNRESOLVED_RETURNS_UNAVAILABLE =
  'أُغلقت الوردية، لكن تعذّر التحقق من المرتجعات غير المؤكدة على هذا الجهاز. راجع سجل المرتجعات، ولا تصرف أي نقد لمرتجع لم تتأكد نتيجته.';

/** RT-998 — the line for a cash apply main refused `shift_not_open`, by who is signed in. */
export function cashNeedsShiftMessage(role: Role | null): string {
  return role === 'cashier' || role === null
    ? SHIFT_COPY.cashNeedsShiftCashier
    : SHIFT_COPY.cashNeedsShiftOther;
}
