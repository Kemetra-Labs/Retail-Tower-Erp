/**
 * RTV-127 (RTV-31 slice 2c): purchases dated before the tenant's books start date. They never post as themselves: what
 * is still open on them enters through the opening (`older-purchases.ts`). Read on the caller's client, under the
 * purchasing settings lock a submit holds exclusively, so "submitted" cannot change before the caller commits.
 */
import type { PoolClient } from 'pg';

import { latestBooksStart, latestCutoverBatch } from '../erp-sync';

export interface BooksDates {
  /** The books start date, or null: the tenant behaves as before. */
  readonly start: string | null;
  /** Whether an opening has been submitted (posted, waiting or refused). */
  readonly submitted: boolean;
}

export async function readBooksDates(client: Pick<PoolClient, 'query'>, tenantId: string): Promise<BooksDates> {
  const start = (await latestBooksStart(client, tenantId))?.startDate ?? null;
  return { start, submitted: start !== null && (await latestCutoverBatch(client, tenantId)) !== null };
}

/** Whether a document of this date is older than the books (dates are `YYYY-MM-DD`). */
export const isOlder = (dates: BooksDates, day: string): boolean => dates.start !== null && day < dates.start;

/** The day a purchase posts in ERPNext when it may not post before the books start. */
export const notBeforeStart = (dates: BooksDates, day: string): string => (isOlder(dates, day) ? dates.start! : day);

/** A receipt that enters through the opening: dated before the books, and ERPNext never heard of it. */
export const isCarried = (dates: BooksDates, receipt: { business_date: string; posting_status_id: string | null }): boolean =>
  isOlder(dates, receipt.business_date) && receipt.posting_status_id === null;
