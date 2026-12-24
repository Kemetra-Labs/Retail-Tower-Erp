/** Why ERPNext refused the lines of an approved count - Jira RTV-43. */
import { countLineRefusals } from '@data-pulse-2/db';
import type { PoolClient } from 'pg';

import { sanitizeRejectionMessage } from '../../common/rejection-message';

export interface ErpRefusal {
  readonly code: string;
  readonly message: string;
}

/** By product. The message is cleaned here: a line's message is stored as the Connector sent it. */
export async function erpRefusalsOf(client: PoolClient, sessionId: string): Promise<ReadonlyMap<string, ErpRefusal>> {
  return new Map(
    (await countLineRefusals(client, sessionId)).map((l) => {
      const code = l.code ?? 'other';
      const silent = code === 'retry_budget_exhausted' ? 'ERPNext gave no final answer after repeated tries.' : 'ERPNext gave no reason.';
      return [l.productId, { code, message: sanitizeRejectionMessage(l.rejectionMessage) ?? silent }];
    }),
  );
}
