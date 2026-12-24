/**
 * BooksStartService — RTV-81 (RTV-31 slice 2a): the one day a tenant's books start in ERPNext, shared by the opening
 * balances and, later, the purchases (`console-books-cutover.openapi.yaml` 1.2.0-draft). Every call runs in ONE
 * transaction under the session tenant (RLS).
 *
 * The date is always a future day everywhere on Earth (`latestToday`, UTC+14), so nothing already entered can be dated on
 * or after it; it can be moved until that day begins, then it is fixed. Recording changes no posting in this release.
 *
 * A write takes the purchasing settings lock, the posting feed sequence lock and the inventory settings lock, in that
 * order (the order purchases, counts and tracked selling use), and reads the clock AFTER them: a call that waited past
 * the boundary must not move a date that has become fixed meanwhile.
 */
import { Inject, Injectable } from "@nestjs/common";
import { lockPostingFeedSequence, runWithTenantContext } from "@data-pulse-2/db";
import { newId } from "@data-pulse-2/shared";
import type { Pool, PoolClient } from "pg";

import { PG_POOL } from "../database";
import { insertBooksStart, latestBooksStart, type BooksStartRow } from "../erp-sync";
import { lockInventorySettingsExclusive } from "../inventory";
import { lockPurchasingSettings } from "../purchasing";
import { insertBooksStartRecordedAudit } from "./books-cutover.audit";
import { latestToday } from "./books-cutover.rules";
import { booksStartConditions, type BooksStartUnmet } from "./books-start.conditions";
import { BOOKS_START_ERP_READER, BOOKS_START_RECORDING, type BooksStartErpReader } from "./books-start.settings";

export type BooksStartRefusal =
  | "books_start_conflict"
  | "books_start_fixed"
  | "books_start_not_future"
  | "books_start_preconditions_unmet";

/** What the refusal `books_start_preconditions_unmet` names (contract `BooksStartUnmetDetails`). */
export interface BooksStartUnmetDetails {
  readonly unmet: readonly BooksStartUnmet[];
  readonly documentsFromStart: number;
}

/** A refusal the contract names (409 or 422). Nothing was written. */
export class BooksStartRefusedError extends Error {
  constructor(
    readonly code: BooksStartRefusal,
    readonly details: BooksStartUnmetDetails | null = null,
  ) {
    super(code);
    this.name = "BooksStartRefusedError";
  }

  get status(): 409 | 422 {
    return this.code === "books_start_not_future" ? 422 : 409;
  }
}

export interface BooksStartBody {
  readonly tenantId: string;
  readonly recordId: string | null;
  readonly startDate: string | null;
  readonly recordedAt: string | null;
  readonly recordedByUserId: string | null;
  readonly recordingEnabled: boolean;
  readonly fixed: boolean;
  readonly unmet: readonly BooksStartUnmet[];
}

export interface SetBooksStartInput {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly requestId: string | null;
  readonly startDate: string;
  readonly expectedRecordId: string | null;
}

async function databaseNow(client: PoolClient): Promise<Date> {
  const r = await client.query<{ now: Date }>(`SELECT clock_timestamp() AS now`);
  return r.rows[0]!.now;
}

/** The day has begun somewhere on Earth, so a document may already be dated on it. */
const hasBegun = (startDate: string, now: Date): boolean => startDate <= latestToday(now);

const earlier = (a: string, b: string): string => (a < b ? a : b);

@Injectable()
export class BooksStartService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(BOOKS_START_RECORDING) private readonly recordingEnabled: boolean,
    @Inject(BOOKS_START_ERP_READER) private readonly erpReader: BooksStartErpReader,
  ) {}

  read(tenantId: string): Promise<BooksStartBody> {
    return runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, (client) => this.body(client, tenantId));
  }

  set(input: SetBooksStartInput): Promise<BooksStartBody> {
    const { tenantId, startDate } = input;
    return runWithTenantContext(this.pool, { tenantId, isPlatformAdmin: false }, async (client) => {
      await lockPurchasingSettings(client, tenantId, "exclusive");
      await lockPostingFeedSequence(client, tenantId);
      await lockInventorySettingsExclusive(client, tenantId);
      const now = await databaseNow(client);
      const current = await latestBooksStart(client, tenantId);
      if ((current?.id ?? null) !== input.expectedRecordId) throw new BooksStartRefusedError("books_start_conflict");
      if (current?.startDate !== startDate) await this.record(client, input, current, now);
      return this.body(client, tenantId);
    });
  }

  private async record(client: PoolClient, input: SetBooksStartInput, current: BooksStartRow | null, now: Date): Promise<void> {
    const { tenantId, startDate } = input;
    if (current !== null && hasBegun(current.startDate, now)) throw new BooksStartRefusedError("books_start_fixed");
    if (hasBegun(startDate, now)) throw new BooksStartRefusedError("books_start_not_future");
    const { unmet, documentsFromStart } = await booksStartConditions(client, tenantId, now, this.erpReader, {
      date: startDate,
      noDocumentFrom: current === null ? startDate : earlier(current.startDate, startDate),
    });
    const blocking = current === null ? unmet : unmet.filter((u) => u.blocksMove);
    if (blocking.length > 0) {
      throw new BooksStartRefusedError("books_start_preconditions_unmet", { unmet: blocking, documentsFromStart });
    }
    const id = newId();
    const replacesId = current?.id ?? null;
    await insertBooksStart(client, { id, tenantId, startDate, replacesId, recordedByUserId: input.actorUserId });
    await insertBooksStartRecordedAudit(client, {
      tenantId,
      actorUserId: input.actorUserId,
      requestId: input.requestId,
      recordId: id,
      replacesRecordId: replacesId,
      oldStartDate: current?.startDate ?? null,
      newStartDate: startDate,
    });
  }

  private async body(client: PoolClient, tenantId: string): Promise<BooksStartBody> {
    const now = await databaseNow(client);
    const current = await latestBooksStart(client, tenantId);
    const { unmet } = await booksStartConditions(client, tenantId, now, this.erpReader, null);
    return {
      tenantId,
      recordId: current?.id ?? null,
      startDate: current?.startDate ?? null,
      recordedAt: current?.recordedAt.toISOString() ?? null,
      recordedByUserId: current?.recordedByUserId ?? null,
      recordingEnabled: this.recordingEnabled,
      fixed: current !== null && hasBegun(current.startDate, now),
      unmet,
    };
  }
}
