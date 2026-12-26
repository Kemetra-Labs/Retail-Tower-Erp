/**
 * RTV-155 — the two shift slips for the cash bag: after a close, and after a cash in or cash out.
 *
 * Composed as receipt bands and serialised by the 008 template engine, then printed through the
 * one print pipeline, like the return slip. Every figure is a stored shift fact; nothing is
 * calculated here, and the Expected Cash is never an input. The difference is printed only when
 * the caller passes it, which it does only where the screen showed it (an approved close).
 *
 * Pure: no clock, no I/O.
 */
import { stripUnprintable, wrapColumns } from '../receipts/receipt-text.js';
import { BandList } from '../receipts/slip-bands.js';
import { renderBands, storeStamp, type BandAlign } from '../receipts/template-engine.js';
import type { RenderedReceipt } from '../receipts/print-pipeline.js';
import { exponentFor, minorUnitsToDecimalString } from '../sales-sync/create-sale-sync-client.js';
import type { ShiftMovementReasonCode } from '../../shared/shift-cashup/types.js';

interface SlipHeader {
  readonly branchName: string | null;
  readonly terminalLabel: string | null;
  readonly shiftId: string;
}

export interface CloseSlipFacts extends SlipHeader {
  readonly currencyCode: string;
  readonly openedAt: string;
  readonly closedAt: string;
  readonly openedByName: string | null;
  readonly closedByName: string | null;
  readonly approvedByName: string | null;
  readonly forced: boolean;
  readonly openingFloatMinor: number;
  readonly payInTotalMinor: number;
  readonly payOutTotalMinor: number;
  readonly countedCashMinor: number;
  /** Null: not printed. */
  readonly varianceMinor: number | null;
}

export interface MovementSlipFacts extends SlipHeader {
  readonly currencyCode: string;
  readonly kind: 'pay_in' | 'pay_out';
  readonly amountMinor: number;
  readonly reasonCode: ShiftMovementReasonCode;
  readonly note: string | null;
  readonly byName: string | null;
  readonly at: string;
}

const DASH = '—';

const REASONS: Readonly<Record<ShiftMovementReasonCode, string>> = {
  bank_drop: 'إيداع بنكي — Bank drop',
  float_top_up: 'زيادة العهدة — Float top-up',
  petty_expense: 'مصروفات نثرية — Petty expense',
  other: 'أخرى — Other',
};

class SlipBands extends BandList {
  /** A stored value: made printable, a dash when empty, wrapped to the roll. */
  value(value: string | null, align: BandAlign): void {
    const clean = stripUnprintable(value ?? '').trim();
    for (const line of wrapColumns(clean === '' ? DASH : clean)) this.text(line, align);
  }

  /** An Arabic and English label, then its value on its own line. */
  field(label: string, value: string | null): void {
    this.text(label, 'rtl');
    this.value(value, 'ltr');
  }
}

function money(minor: number, currencyCode: string): string {
  return `${minorUnitsToDecimalString(minor, exponentFor(currencyCode))} ${currencyCode}`;
}

function start(title: string, english: string, facts: SlipHeader, copy: boolean): SlipBands {
  const out = new SlipBands();
  if (copy) {
    out.rule('#');
    out.text('نسخة — COPY', 'center', true);
    out.rule('#');
  }
  out.rule('=');
  out.value(facts.branchName, 'rtl');
  out.field('الجهاز — Till', facts.terminalLabel);
  out.rule('-');
  out.text(title, 'rtl', true);
  out.text(english, 'center', true);
  out.rule('-');
  out.field('مرجع الوردية — Shift', facts.shiftId);
  return out;
}

function signatures(out: SlipBands): void {
  for (const label of ['توقيع الكاشير — Cashier', 'توقيع المدير — Manager']) {
    out.text(label, 'rtl');
    out.text(' ', 'ltr');
    out.text('______________________________', 'ltr');
  }
  out.rule('=');
}

export function renderCloseSlip(facts: CloseSlipFacts, copy: boolean): RenderedReceipt {
  const out = start('إقفال الوردية', 'SHIFT CLOSE', facts, copy);
  if (facts.forced) out.text('إقفال إجباري — Forced close', 'rtl', true);
  out.field('فتحها — Opened by', facts.openedByName);
  out.field('وقت الفتح — Opened at', storeStamp(facts.openedAt));
  out.field('أقفلها — Closed by', facts.closedByName);
  out.field('وقت الإقفال — Closed at', storeStamp(facts.closedAt));
  if (facts.approvedByName !== null) {
    out.field('اعتمدها المدير — Approved by', facts.approvedByName);
  }
  out.rule('-');
  const amount = (minor: number): string => money(minor, facts.currencyCode);
  out.field('العهدة الافتتاحية — Opening float', amount(facts.openingFloatMinor));
  out.field('نقدية داخلة — Cash in', amount(facts.payInTotalMinor));
  out.field('نقدية خارجة — Cash out', amount(facts.payOutTotalMinor));
  out.field('النقدية المعدودة — Counted cash', amount(facts.countedCashMinor));
  if (facts.varianceMinor !== null) out.field('الفرق — Difference', amount(facts.varianceMinor));
  out.rule('-');
  signatures(out);
  return renderBands(out.bands);
}

export function renderMovementSlip(facts: MovementSlipFacts, copy: boolean): RenderedReceipt {
  const out =
    facts.kind === 'pay_in'
      ? start('نقدية داخلة', 'CASH IN', facts, copy)
      : start('نقدية خارجة', 'CASH OUT', facts, copy);
  out.field('المبلغ — Amount', money(facts.amountMinor, facts.currencyCode));
  out.field('السبب — Reason', REASONS[facts.reasonCode]);
  if (facts.note !== null) out.field('ملاحظة — Note', facts.note);
  out.field('سجلها — Recorded by', facts.byName);
  out.field('الوقت — Time', storeStamp(facts.at));
  out.rule('-');
  signatures(out);
  return renderBands(out.bands);
}
