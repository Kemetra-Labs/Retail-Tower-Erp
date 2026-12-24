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
    (await countLineRefusals(client, sessionId)).map((l) => [
      l.productId,
      { code: l.code ?? 'other', message: sanitizeRejectionMessage(l.rejectionMessage) ?? 'ERPNext gave no reason.' },
    ]),
  );
}
