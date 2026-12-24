/**
 * When a Count Session is finished — Jira RTV-32. One rule for the Count Sessions off switch and for store deletion.
 *
 * `needs_attention` is not "unfinished": no command leaves that state, so treating it as open would block the shop for
 * ever. What matters is whether a work item still waits for ERPNext: until it is answered, or its retries ran out, a
 * second count could overtake the first.
 */
import { unansweredCountWorkItems } from '@data-pulse-2/db';
import type { PoolClient } from 'pg';

/** People are still counting or reviewing. */
const BEFORE_APPROVAL: readonly string[] = ['open', 'cut_taken', 'submitted'];

/** The unfinished sessions of a store (or of the whole tenant) by id: before approval, or with an unanswered work item. */
export async function unfinishedCountSessionIds(
  client: PoolClient,
  scope: { readonly tenantId: string } | { readonly storeId: string },
): Promise<string[]> {
  const [column, id] = 'storeId' in scope ? ['store_id', scope.storeId] : ['tenant_id', scope.tenantId];
  // The states first: a session approved between the two reads is then found by the second.
  const early = await client.query<{ id: string }>(
    `SELECT id FROM count_sessions WHERE ${column} = $1 AND state = ANY($2::text[])`,
    [id, BEFORE_APPROVAL],
  );
  const waiting = await unansweredCountWorkItems(client, scope);
  return [...new Set([...early.rows.map((r) => r.id), ...waiting.map((w) => w.sessionId)])].sort();
}

/**
 * True when another session holds one of the products. After approval a product is held only while the work item that carries it
 * still waits for ERPNext. A refused line has none (RTV-37), and after an answer a new count is the way to repair
 * what is still wrong. The caller holds the store's `count_sessions:` lock.
 */
export async function isAnyProductHeld(client: PoolClient, storeId: string, productIds: readonly string[]): Promise<boolean> {
  // The states first, as in `unfinishedCountSessionIds`.
  const early = await client.query(
    `SELECT 1 FROM count_sessions s JOIN count_session_lines l ON l.session_id = s.id
      WHERE s.store_id = $1 AND s.state = ANY($2::text[]) AND l.tenant_product_ref = ANY($3::uuid[]) LIMIT 1`,
    [storeId, BEFORE_APPROVAL, productIds],
  );
  if (early.rows.length > 0) return true;
  const waiting = await unansweredCountWorkItems(client, { storeId });
  const carried = await client.query(
    `SELECT 1 FROM count_posting_lines WHERE intent_id = ANY($1::uuid[]) AND tenant_product_ref = ANY($2::uuid[]) LIMIT 1`,
    [waiting.map((w) => w.intentId), productIds],
  );
  return carried.rows.length > 0;
}
