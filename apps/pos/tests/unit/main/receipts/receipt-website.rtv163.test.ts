/**
 * RTV-163 — the receipt prints a website only when the till has one configured.
 *
 * Every sale receipt the till renders (first print, preview, duplicate, and the
 * store-history duplicate) goes through the one composition, so each is checked
 * with the value unset, blank and set. The return and sale-record slips are
 * composed separately and never print a website; their own tests check that.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  composeReceiptBands,
  renderBands,
  renderReceipt,
} from '../../../../src/main/receipts/template-engine.js';
import type { ReceiptPayload } from '../../../../src/shared/receipts/types.js';
import type { SaleId, SaleNumber } from '../../../../src/shared/sales/types.js';

const ENV = 'POS_PULSE_RECEIPT_WEBSITE';

function payload(variant: ReceiptPayload['variant']): ReceiptPayload {
  return {
    variant,
    sale_id: 'sale-1' as SaleId,
    sale_number: 'TERM-01-2026-05-27-000001' as SaleNumber,
    receipt_number: 'TERM-01-2026-05-27-000001',
    tenant_tax_registration_id: '100123456789012',
    branch_name: 'صيدلية الرحمة قناطر',
    branch_address: 'الفرع الرئيسي',
    terminal_label: 'TERM-01',
    selling_operator_display_name: 'Mohamed Ahmed',
    subtotal_minor: 12500,
    total_tax_minor: 0,
    total_change_due_minor: 0,
    lines: [
      {
        item_ref: 'SKU-001',
        display_name: 'Augmentin 625mg box 14 tab',
        quantity: 1,
        unit_price_minor: 12500,
        line_subtotal_minor: 12500,
        note: null,
      },
    ],
    tender_lines_summary: [{ tender_type: 'cash', amount_applied_minor: 12500 }],
    settled_at: '2026-05-27T08:42:18.000Z',
    finalized_at: '2026-05-27T08:42:19.000Z',
    local_calendar_day: '2026-05-27',
    ...(variant === 'reprint_duplicate'
      ? { reprinted_at: '2026-05-28T08:00:00.000Z', duplicate_copy_sequence_number: 2 }
      : {}),
  };
}

const OUTPUTS: readonly [string, () => { escpos: Uint8Array; html: string }][] = [
  ['first print', () => renderReceipt(payload('first_print'))],
  ['preview', () => renderReceipt(payload('preview'))],
  ['duplicate', () => renderReceipt(payload('reprint_duplicate'))],
  ['store-history duplicate', () => renderBands(composeReceiptBands(payload('reprint_duplicate')))],
];

const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

/** The HTML rows between the thank-you line and the closing rule. */
function afterThanks(html: string): string[] {
  const rows = html.split('\n');
  const thanks = rows.findIndex((row) => row.includes('Thank you'));
  return rows.slice(thanks + 1, -1);
}

describe('RTV-163 receipt website', () => {
  beforeEach(() => {
    vi.stubEnv(ENV, undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe.each(OUTPUTS)('%s', (_name, render) => {
    it.each([
      ['unset', undefined],
      ['blank', '   '],
    ])('prints no website and no empty band when %s', (_case, value) => {
      vi.stubEnv(ENV, value);
      const out = render();

      expect(out.html).not.toContain('example.test');
      expect(out.html).not.toContain('www.');
      expect(decode(out.escpos)).not.toContain('www.');
      // Only the closing rule follows the thank-you line.
      expect(afterThanks(out.html)).toEqual([expect.stringContaining('class="rule"')]);
    });

    it('prints the configured website, trimmed, under the thank-you line', () => {
      vi.stubEnv(ENV, '  www.shop.example  ');
      const out = render();

      expect(afterThanks(out.html)).toEqual([
        expect.stringContaining('>www.shop.example</div>'),
        expect.stringContaining('class="rule"'),
      ]);
      expect(decode(out.escpos)).toContain('www.shop.example\n');
    });
  });
});
