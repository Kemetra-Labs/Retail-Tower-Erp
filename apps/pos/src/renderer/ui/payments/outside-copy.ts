import type { ExternalMethod, PaymentAttemptRendererView } from '../../../shared/payments/types.js';
import type { TenderKind } from '../../v5/checkout/TenderPicker.js';
import type { OutsideKind } from '../../stores/payment-store.js';
import {
  BACK_REASON_COPY,
  CARD_CANCEL_BODY,
  CARD_CANCEL_TITLE,
  type BackReason,
} from './payment-surface-logic.js';
import {
  CARD_HELD_AMOUNT_CHANGED_COPY,
  CARD_HELD_CANCEL_REFUSED_COPY,
  CARD_HELD_COPY,
  CARD_HELD_ELSEWHERE_COPY,
  CARD_READ_FAILED_COPY,
  CARD_UNRECORDED_AMOUNT_CHANGED_COPY,
  CARD_UNRECORDED_BLOCKED_COPY,
  CARD_UNRECORDED_COPY,
  CARD_UNRECORDED_ELSEWHERE_COPY,
} from './payment-read-copy.js';

/**
 * RTV-170 — the lines about a payment made outside the till, by what it was. A mobile wallet and an
 * InstaPay payment follow every card rule (exact amount, never asked for twice, held when it could
 * not be recorded), but there is no card machine: the cashier checks that the money arrived, and a
 * cancel means giving it back to the customer. The card lines are the existing ones, unchanged.
 *
 * Arabic wording for the two new methods is pending the owner's look.
 */
interface OutsideCopy {
  /** The instruction on the entry, and its fields. */
  readonly entryLabel: string;
  readonly instruction: string;
  readonly amountLabel: string;
  readonly referenceLabel: string;
  readonly confirm: string;
  /** Not recorded: on the entry, on the method list, when the amount owed changed. */
  readonly unrecorded: string;
  readonly unrecordedElsewhere: string;
  readonly unrecordedAmountChanged: string;
  readonly blocked: string;
  readonly readFailed: string;
  /** The same while main holds the payment (a cancel is refused then). */
  readonly held: string;
  readonly heldElsewhere: string;
  readonly heldAmountChanged: string;
  readonly heldCancelRefused: string;
}

const CARD: OutsideCopy = {
  entryLabel: 'إدخال مرجع جهاز الشبكة',
  instruction: 'أكمل العملية على جهاز البطاقات، ثم سجّل النتيجة.',
  amountLabel: 'المبلغ المُقتطع',
  referenceLabel: 'المرجع (اختياري، حتى 6 خانات)',
  confirm: 'تأكيد معالجة جهاز البطاقات',
  unrecorded: CARD_UNRECORDED_COPY,
  unrecordedElsewhere: CARD_UNRECORDED_ELSEWHERE_COPY,
  unrecordedAmountChanged: CARD_UNRECORDED_AMOUNT_CHANGED_COPY,
  blocked: CARD_UNRECORDED_BLOCKED_COPY,
  readFailed: CARD_READ_FAILED_COPY,
  held: CARD_HELD_COPY,
  heldElsewhere: CARD_HELD_ELSEWHERE_COPY,
  heldAmountChanged: CARD_HELD_AMOUNT_CHANGED_COPY,
  heldCancelRefused: CARD_HELD_CANCEL_REFUSED_COPY,
};

/** `of` follows «مبلغ»; `tile` is the tile's own name. */
function transferCopy(of: string, tile: string, instruction: string): OutsideCopy {
  const notHere = `لم يُسجَّل مبلغ ${of} هنا.`;
  const changed = `لم يُسجَّل مبلغ سابق من ${of}، والمبلغ المستحق تغيّر.`;
  return {
    entryLabel: `تسجيل دفع ${of}`,
    instruction,
    amountLabel: 'المبلغ المطلوب',
    referenceLabel: 'آخر 6 خانات من رقم العملية (اختياري)',
    confirm: 'تأكيد وصول المبلغ',
    unrecorded: `${notHere} إذا وصل المبلغ فلا تطلبه من العميل مرة أخرى، واضغط الزر مرة أخرى لتسجيله. إذا لم يصل فاضغط «إلغاء». إذا بقيت الرسالة فاطلب المدير.`,
    unrecordedElsewhere: `${notHere} لا تطلبه من العميل مرة أخرى. اختر «${tile}» لتسجيله إذا وصل، أو لإلغاء الدفع.`,
    unrecordedAmountChanged: `${changed} أعد للعميل ما وصل، ثم اضغط «إلغاء».`,
    blocked: `${notHere} لا تطلبه من العميل مرة أخرى.`,
    readFailed: `تعذّر التأكد من تسجيل مبلغ ${of}. لا تطلبه من العميل مرة أخرى. اضغط «إعادة المحاولة» للتحقق.`,
    held: `${notHere} إذا وصل المبلغ فلا تطلبه من العميل مرة أخرى، واضغط الزر مرة أخرى لتسجيله. وإلا فعلّق البيع واطلب المدير.`,
    heldElsewhere: `${notHere} لا تطلبه من العميل مرة أخرى. اختر «${tile}» لتسجيله إذا وصل. وإلا فعلّق البيع واطلب المدير.`,
    heldAmountChanged: `${changed} لا تطلب من العميل أي مبلغ. علّق البيع واطلب المدير.`,
    heldCancelRefused:
      'لم يُلغَ الدفع هنا. لا تطلب المبلغ من العميل مرة أخرى، ولا تسجّل مبلغًا أعدته إليه. علّق البيع واطلب المدير.',
  };
}

const TRANSFERS: Readonly<Record<ExternalMethod, OutsideCopy>> = {
  mobile_wallet: transferCopy(
    'المحفظة',
    'محفظة إلكترونية',
    'تأكد أن المبلغ وصل إلى محفظة المتجر، ثم سجّله هنا.',
  ),
  instapay: transferCopy(
    'إنستاباي',
    'إنستاباي',
    'تأكد أن المبلغ وصل إلى حساب المتجر على إنستاباي، ثم سجّله هنا.',
  ),
};

/** The lines for one method; `undefined` is the card machine. */
export function outsideCopy(method: ExternalMethod | undefined): OutsideCopy {
  return method === undefined ? CARD : TRANSFERS[method];
}

/** The method a tile records, or undefined for the card, cash and voucher tiles. */
export function methodOfKind(kind: TenderKind | null): ExternalMethod | undefined {
  return kind === 'mobile_wallet' || kind === 'instapay' ? kind : undefined;
}

/** The tile an outside payment belongs to. */
export function kindOfMethod(method: ExternalMethod | undefined): TenderKind {
  return method ?? 'external_card_terminal';
}

/** The tile a recorded line belongs to. */
export function kindOfLine(
  line: Pick<PaymentAttemptRendererView['tender_lines'][number], 'tender_type' | 'external_method'>,
): TenderKind {
  return line.external_method ?? line.tender_type;
}

/** What a cancel here does not undo outside, by which payments may stand on the sale. */
interface CancelCopy {
  readonly title: string;
  readonly body: string;
  /** M-P13 — after the cancel, for the rest of this Checkout. */
  readonly after: string;
}

const CARD_CANCEL: CancelCopy = {
  title: CARD_CANCEL_TITLE,
  body: CARD_CANCEL_BODY,
  after: BACK_REASON_COPY.card_void,
};

const TRANSFER_CANCEL: CancelCopy = {
  title: 'إلغاء الدفع هنا لا يعيد المبلغ المحوَّل إلى العميل.',
  body: 'أعد المبلغ إلى العميل أولاً، ثم أكّد.',
  after: 'أُلغي الدفع هنا فقط. أعد المبلغ المحوَّل إلى العميل قبل أي دفع جديد.',
};

const MIXED_CANCEL: CancelCopy = {
  title: 'إلغاء الدفع هنا لا يلغي خصم البطاقة ولا يعيد المبلغ المحوَّل.',
  body: 'ألغِ العملية على جهاز البطاقات، وأعد المبلغ المحوَّل إلى العميل، ثم أكّد.',
  after:
    'أُلغي الدفع هنا فقط. ألغِ العملية على جهاز البطاقات وأعد المبلغ المحوَّل إلى العميل قبل أي دفع جديد.',
};

export function cancelCopy(kinds: readonly OutsideKind[]): CancelCopy {
  if (!kinds.some((kind) => kind !== 'card')) return CARD_CANCEL;
  return kinds.includes('card') ? MIXED_CANCEL : TRANSFER_CANCEL;
}

/** Why Back is closed, naming what the cashier must undo outside when a cancel left it standing. */
export function backReasonCopy(reason: BackReason, kinds: readonly OutsideKind[]): string {
  return reason === 'card_void' ? cancelCopy(kinds).after : BACK_REASON_COPY[reason];
}
