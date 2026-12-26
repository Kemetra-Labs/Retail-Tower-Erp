/**
 * RTV-170 — the capture body of a sale paid by mobile wallet or InstaPay: its own method and the
 * reference the cashier typed. A card sale's body is what it always was.
 */
import { describe, expect, it } from 'vitest';

import { TenderNotSendableError, buildCapturePayload } from '../capture-payload.js';
import { toWireBody } from '../create-sale-sync-client.js';
import type { ContractSaleTender } from './__contract__/capture-sale-request.contract.js';
import { localSaleRow } from '../../sale-history/__tests__/__helpers__/service-fixtures.js';

const L1 = 'a1111111-1111-4111-8111-111111111111';
const L2 = 'b2222222-2222-4222-8222-222222222222';
const SINCE = '2020-01-01T00:00:00.000Z';
const MERGED = { tendersSince: SINCE };
const PER_LINE = { tendersSince: SINCE, tenderRefsSince: SINCE };

interface Line {
  method?: string;
  minor: number;
  reference?: string;
  type?: string;
}

function tenders(
  lines: readonly Line[],
  options: Parameters<typeof buildCapturePayload>[1],
): ContractSaleTender[] | undefined {
  const summary = lines.map((line, i) => ({
    tender_type: line.type ?? 'external_card_terminal',
    amount_applied_minor: line.minor,
    ...(line.reference === undefined ? {} : { external_reference: line.reference }),
    ...(line.method === undefined ? {} : { external_method: line.method }),
    tender_line_id: i === 0 ? L1 : L2,
    sequence: i + 1,
  }));
  const sale = {
    ...localSaleRow(),
    subtotal_minor: lines.reduce((sum, line) => sum + line.minor, 0),
    total_change_due_minor: 0,
    tender_lines_summary_json: JSON.stringify(summary),
  };
  return toWireBody(buildCapturePayload(sale, options), 'EGP').tenders;
}

describe('RTV-170 — one tender per line', () => {
  it('sends the method, the amount and the reference, with the line identity', () => {
    const lines = [
      { method: 'mobile_wallet', minor: 1000, reference: 'A1B2C3' },
      { method: 'instapay', minor: 500 },
    ];
    expect(tenders(lines, PER_LINE)).toEqual([
      { method: 'mobile_wallet', amount: '10.00', reference: 'A1B2C3', tenderRef: L1, sequence: 1 },
      { method: 'instapay', amount: '5.00', tenderRef: L2, sequence: 2 },
    ]);
  });

  it('never sends a card reference, masked or not', () => {
    expect(tenders([{ minor: 1500, reference: '*****' }], PER_LINE)).toEqual([
      { method: 'card_external', amount: '15.00', tenderRef: L1, sequence: 1 },
    ]);
  });
});

describe('RTV-170 — a till still merging payments of one method', () => {
  it('keeps the methods apart, and a single payment keeps its reference', () => {
    const lines = [{ minor: 1000 }, { method: 'instapay', minor: 500, reference: '99' }];
    expect(tenders(lines, MERGED)).toEqual([
      { method: 'card_external', amount: '10.00' },
      { method: 'instapay', amount: '5.00', reference: '99' },
    ]);
  });

  it('two payments merged into one entry send no reference: it would name only one', () => {
    const lines = [
      { method: 'instapay', minor: 1000, reference: 'AA' },
      { method: 'instapay', minor: 500, reference: 'BB' },
    ];
    expect(tenders(lines, MERGED)).toEqual([{ method: 'instapay', amount: '15.00' }]);
  });
});

describe('RTV-170 — what cannot be sent is never sent as a card', () => {
  it.each<[string, Line]>([
    ['an unknown method', { method: 'paypal', minor: 1500 }],
    ['a method on cash', { type: 'cash', method: 'instapay', minor: 1500 }],
    ['a masked reference', { method: 'instapay', minor: 1500, reference: '*****' }],
    ['a long reference', { method: 'instapay', minor: 1500, reference: '1234567' }],
  ])('%s', (_name, line) => {
    expect(() => tenders([line], MERGED)).toThrow(TenderNotSendableError);
    expect(() => tenders([line], PER_LINE)).toThrow(TenderNotSendableError);
  });
});
