/**
 * RTV-152 — the sales of the STORE that carry one sale number, read from Backend-Core's sale history
 * (`sale-history.yaml`, the manager's envelope), so a sale made on another till can be returned here.
 *
 * The history needs a business-day range. The sale number carries its own day
 * (`<label>-<YYYY-MM-DD>-<NNNNNN>`) and the server's business day is the store day of the same
 * instant, so one day either side always holds it. A number with no day in it is not searched.
 * Online only; nothing is cached or stored.
 */
import { saleNumberDayIn } from '../../shared/sales/sale-number-display.js';
import type { SaleHistoryClient } from '../sale-history/sale-history-client.js';
import type { OperatorEnvelope } from './returns-client.js';

/** One sale of the store with the asked number. */
export interface StoreSale {
  readonly saleRef: string;
  /** The label of the till that sold it, when the server knows one. */
  readonly terminalLabel: string | null;
  readonly soldAt: string;
  readonly totalMinor: number;
}

export type StoreSalesOutcome =
  | { readonly kind: 'ok'; readonly sales: readonly StoreSale[] }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'unauthorized' };

export interface StoreSales {
  /** Never rejects. No envelope: no request, `unauthorized`. */
  find(saleNumber: string, envelope: OperatorEnvelope): Promise<StoreSalesOutcome>;
}

/** A number is unique per till and day, so one page always holds every match of a store. */
const PAGE_SIZE = 50;
const DAY_MS = 86_400_000;

function shiftDay(day: string, days: number): string | null {
  const at = Date.parse(`${day}T00:00:00Z`);
  return Number.isNaN(at) ? null : new Date(at + days * DAY_MS).toISOString().slice(0, 10);
}

export function createStoreSales(client: Pick<SaleHistoryClient, 'list'>): StoreSales {
  return {
    async find(saleNumber, envelope) {
      if (envelope === null) return { kind: 'unauthorized' };
      const day = saleNumberDayIn(saleNumber);
      const from = day === null ? null : shiftDay(day, -1);
      const to = day === null ? null : shiftDay(day, 1);
      if (from === null || to === null) return { kind: 'ok', sales: [] };
      const outcome = await client.list(
        { from, to, pageSize: PAGE_SIZE, cursor: null, saleNumber },
        { kind: 'envelope', token: envelope },
      );
      if (outcome.kind === 'unauthorized') return { kind: 'unauthorized' };
      if (outcome.kind !== 'ok') return { kind: 'unavailable' };
      const sales = outcome.page.rows
        // The server filters by number; a row that does not carry it is never trusted.
        .filter((row) => row.sale_number === saleNumber)
        .map((row) => ({
          saleRef: row.sale_ref,
          terminalLabel: row.device_label,
          soldAt: row.occurred_at,
          totalMinor: row.total_minor,
        }));
      return { kind: 'ok', sales };
    },
  };
}
