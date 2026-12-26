/** RTV-152: reading the store's sales with one number; every doubt is an empty or failed answer. */
import { describe, expect, it, vi } from 'vitest';

import type { ListOutcome } from '../../sale-history/sale-history-client.js';
import { createStoreSales } from '../returns-store-sales.js';

const NUMBER = 'T2-2026-10-04-000007';

function storeAnswering(outcome: ListOutcome) {
  const list = vi.fn().mockResolvedValue(outcome);
  return { list, sales: createStoreSales({ list }) };
}

describe('store sales by number', () => {
  it('asks for nothing without a manager envelope', async () => {
    const { list, sales } = storeAnswering({ kind: 'unreachable' });
    await expect(sales.find(NUMBER, null)).resolves.toEqual({ kind: 'unauthorized' });
    expect(list).not.toHaveBeenCalled();
  });

  it.each(['000007', 'T2-2026-99-99-000007'])(
    'asks for nothing when %s holds no usable day',
    async (number) => {
      const { list, sales } = storeAnswering({ kind: 'unreachable' });
      await expect(sales.find(number, 'envelope')).resolves.toEqual({ kind: 'ok', sales: [] });
      expect(list).not.toHaveBeenCalled();
    },
  );

  it('says unauthorized when the server refuses the manager', async () => {
    const { sales } = storeAnswering({ kind: 'unauthorized' });
    await expect(sales.find(NUMBER, 'envelope')).resolves.toEqual({ kind: 'unauthorized' });
  });

  it.each(['unreachable', 'server_error', 'unreadable', 'invalid', 'not_found'] as const)(
    'says unavailable on %s, never "no such sale"',
    async (kind) => {
      const { sales } = storeAnswering({ kind });
      await expect(sales.find(NUMBER, 'envelope')).resolves.toEqual({ kind: 'unavailable' });
    },
  );
});
